"""OpenRouter client with the Messages-API surface the app was written against.

The crawl, explore, linker and Co-Scientist code builds Anthropic-style
requests (``system``, ``messages`` of content blocks, ``tools`` with
``input_schema``, ``output_config``) and reads Anthropic-style responses
(``content`` blocks, ``stop_reason``, ``usage``). ``OpenRouterClient``
translates both ways onto OpenRouter's OpenAI-compatible chat completions,
so any OpenRouter model (``DATASETS_MODEL``) can drive it.

Server tools: ``web_search`` and ``web_fetch`` entries in ``tools`` are run
here, inside one ``create`` call, and returned as ``server_tool_use`` /
``web_tool_result`` blocks (like Anthropic's server tools), so callers only
ever see their own client tools as ``tool_use``. Search goes through
OpenRouter's web plugin; fetch is a plain public-host GET.
"""
from __future__ import annotations

import io
import json
import logging
import re
from types import SimpleNamespace as NS
from typing import Any, Callable

import requests

log = logging.getLogger(__name__)

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
WEB_TOOL_NAMES = ("web_search", "web_fetch")
MAX_INTERNAL_ROUNDS = 12      # web-tool rounds per create() before "pause_turn"
FETCH_MAX_BYTES = 5 * 1024 * 1024
_EFFORT = {"low": "low", "medium": "medium", "high": "high", "xhigh": "high", "max": "high"}

WEB_SEARCH_FN = {
    "name": "web_search",
    "description": "Search the web. Returns result titles, URLs and snippets.",
    "parameters": {"type": "object", "additionalProperties": False, "required": ["query"],
                   "properties": {"query": {"type": "string"}}},
}
WEB_FETCH_FN = {
    "name": "web_fetch",
    "description": "Fetch a public web page or PDF by URL and return its text.",
    "parameters": {"type": "object", "additionalProperties": False, "required": ["url"],
                   "properties": {"url": {"type": "string"}}},
}


def _g(b: Any, key: str, default: Any = None) -> Any:
    """Field of a content block, whether it is a dict or an object."""
    if isinstance(b, dict):
        return b.get(key, default)
    return getattr(b, key, default)


def _text_of(content: Any) -> str:
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(_g(b, "text", "") or "" for b in content if _g(b, "type") == "text")
    return str(content)


def _schema_name(fmt: dict) -> str:
    return re.sub(r"[^A-Za-z0-9_-]", "_", str(fmt.get("name") or "output"))[:64]


def extract_json(text: str) -> str:
    """The JSON object in a model reply: strips code fences and any prose
    around it. Returns the text unchanged if no object parses."""
    t = text.strip()
    m = re.search(r"```(?:json)?\s*(.*?)```", t, re.S)
    if m:
        t = m.group(1).strip()
    try:
        json.loads(t)
        return t
    except ValueError:
        pass
    start, end = t.find("{"), t.rfind("}")
    if start != -1 and end > start:
        cand = t[start:end + 1]
        try:
            json.loads(cand)
            return cand
        except ValueError:
            pass
    return text


# ------------------------------------------------------------ conversion in
def to_openai_messages(system: Any, messages: list[dict]) -> list[dict]:
    out: list[dict] = []
    sys_text = _text_of(system)
    if sys_text:
        out.append({"role": "system", "content": sys_text})
    for m in messages:
        role, content = m["role"], m.get("content")
        if role == "assistant":
            out.extend(_assistant_to_openai(content))
            continue
        if isinstance(content, str):
            out.append({"role": "user", "content": content})
            continue
        texts = []
        for b in content or []:
            t = _g(b, "type")
            if t == "tool_result":
                body = _g(b, "content")
                body = body if isinstance(body, str) else (
                    _text_of(body) if isinstance(body, list) else json.dumps(body))
                if _g(b, "is_error"):
                    body = "ERROR: " + body
                out.append({"role": "tool", "tool_call_id": _g(b, "tool_use_id"),
                            "content": body})
            elif t == "text":
                texts.append(_g(b, "text", ""))
        if texts:
            out.append({"role": "user", "content": "\n\n".join(texts)})
    return out


def _assistant_to_openai(content: Any) -> list[dict]:
    """One OpenAI assistant message (+ tool messages for web results) per
    internal round of a returned response."""
    if isinstance(content, str):
        return [{"role": "assistant", "content": content}]
    rounds: dict[int, dict] = {}
    order: list[int] = []
    for b in content or []:
        r = _g(b, "round", 0) or 0
        if r not in rounds:
            rounds[r] = {"text": [], "calls": [], "results": [], "reasoning": None}
            order.append(r)
        cur, t = rounds[r], _g(b, "type")
        if t == "text":
            cur["text"].append(_g(b, "text", ""))
        elif t in ("tool_use", "server_tool_use"):
            cur["calls"].append({"id": _g(b, "id"), "type": "function", "function": {
                "name": _g(b, "name"), "arguments": json.dumps(_g(b, "input") or {})}})
        elif t == "web_tool_result":
            cur["results"].append({"role": "tool", "tool_call_id": _g(b, "tool_use_id"),
                                   "content": _g(b, "content", "")})
        elif t == "thinking" and _g(b, "reasoning_details"):
            cur["reasoning"] = _g(b, "reasoning_details")
    out: list[dict] = []
    for r in order:
        cur = rounds[r]
        msg: dict[str, Any] = {"role": "assistant", "content": "".join(cur["text"]) or None}
        if cur["calls"]:
            msg["tool_calls"] = cur["calls"]
        if cur["reasoning"]:
            msg["reasoning_details"] = cur["reasoning"]
        if msg["content"] is None and not cur["calls"]:
            msg["content"] = ""
        out.append(msg)
        out.extend(cur["results"])
    return out


def to_openai_tools(tools: list[dict] | None) -> tuple[list[dict], dict[str, int]]:
    """(function tools, max uses per web tool)."""
    fns, limits = [], {}
    for t in tools or []:
        typ = str(t.get("type", ""))
        if typ.startswith("web_search") or (t.get("name") == "web_search" and "input_schema" not in t):
            fns.append({"type": "function", "function": WEB_SEARCH_FN})
            limits["web_search"] = int(t.get("max_uses") or 5)
        elif typ.startswith("web_fetch") or (t.get("name") == "web_fetch" and "input_schema" not in t):
            fns.append({"type": "function", "function": WEB_FETCH_FN})
            limits["web_fetch"] = int(t.get("max_uses") or 5)
            limits["_fetch_chars"] = int(t.get("max_content_tokens") or 20000) * 4
        else:
            fns.append({"type": "function", "function": {
                "name": t["name"], "description": t.get("description", ""),
                "parameters": t.get("input_schema") or {"type": "object", "properties": {}}}})
    return fns, limits


# ------------------------------------------------------------ the client
class OpenRouterClient:
    """``client.beta.messages.create(**kw)`` / ``client.create_streaming``
    over OpenRouter. ``kw`` is an Anthropic Messages request."""

    def __init__(self, api_key: str | None, base_url: str = OPENROUTER_BASE_URL,
                 timeout: float = 600, allow_private: bool = False,
                 session: requests.Session | None = None):
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.allow_private = allow_private
        self.http = session or requests.Session()
        self.beta = NS(messages=NS(create=self.create))
        self.messages = self.beta.messages

    # -- public
    def create(self, **kw) -> NS:
        return self._run(kw, None)

    def create_streaming(self, on_delta: Callable[[str, str], None], **kw) -> NS:
        return self._run(kw, on_delta)

    # -- request
    def _payload(self, kw: dict, oa_msgs: list[dict], fns: list[dict]) -> dict:
        p: dict[str, Any] = {"model": kw["model"], "messages": oa_msgs,
                             "max_tokens": kw.get("max_tokens", 16000)}
        if fns:
            p["tools"] = fns
        oc = kw.get("output_config") or {}
        effort = _EFFORT.get(str(oc.get("effort", "")).lower())
        thinking = kw.get("thinking") or {}
        if thinking.get("type") == "disabled":
            p["reasoning"] = {"enabled": False}
        elif effort:
            p["reasoning"] = {"effort": effort}
        fmt = oc.get("format")
        if fmt and fmt.get("type") == "json_schema":
            p["response_format"] = {"type": "json_schema", "json_schema": {
                "name": _schema_name(fmt), "strict": True, "schema": fmt["schema"]}}
        return p

    def _post(self, payload: dict, on_delta: Callable[[str, str], None] | None) -> dict:
        headers = {"Authorization": f"Bearer {self.api_key}",
                   "Content-Type": "application/json",
                   "X-Title": "PAHL Datasets"}
        url = f"{self.base_url}/chat/completions"
        if on_delta is None:
            r = self.http.post(url, json=payload, headers=headers, timeout=self.timeout)
            if r.status_code >= 400:
                raise RuntimeError(f"OpenRouter {r.status_code}: {r.text[:300]}")
            data = r.json()
            if data.get("error"):
                raise RuntimeError(f"OpenRouter error: {str(data['error'])[:300]}")
            ch = (data.get("choices") or [{}])[0]
            msg = ch.get("message") or {}
            return {"content": msg.get("content") or "", "reasoning": msg.get("reasoning") or "",
                    "reasoning_details": msg.get("reasoning_details"),
                    "tool_calls": msg.get("tool_calls") or [],
                    "finish_reason": ch.get("finish_reason"), "usage": data.get("usage") or {}}
        return self._post_stream(url, {**payload, "stream": True}, headers, on_delta)

    def _post_stream(self, url, payload, headers, on_delta) -> dict:
        acc = {"content": "", "reasoning": "", "reasoning_details": None, "tool_calls": [],
               "finish_reason": None, "usage": {}}
        calls: dict[int, dict] = {}
        with self.http.post(url, json=payload, headers=headers, timeout=self.timeout,
                            stream=True) as r:
            if r.status_code >= 400:
                raise RuntimeError(f"OpenRouter {r.status_code}: {r.text[:300]}")
            for raw in r.iter_lines(decode_unicode=True):
                if not raw or not raw.startswith("data:"):
                    continue
                data = raw[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    ev = json.loads(data)
                except ValueError:
                    continue
                if ev.get("error"):
                    raise RuntimeError(f"OpenRouter error: {str(ev['error'])[:300]}")
                if ev.get("usage"):
                    acc["usage"] = ev["usage"]
                for ch in ev.get("choices") or []:
                    d = ch.get("delta") or {}
                    if d.get("reasoning"):
                        acc["reasoning"] += d["reasoning"]
                        on_delta("thinking", d["reasoning"])
                    if d.get("content"):
                        acc["content"] += d["content"]
                        on_delta("text", d["content"])
                    for tc in d.get("tool_calls") or []:
                        c = calls.setdefault(tc.get("index", 0), {
                            "id": "", "type": "function", "function": {"name": "", "arguments": ""}})
                        if tc.get("id"):
                            c["id"] = tc["id"]
                        fn = tc.get("function") or {}
                        c["function"]["name"] += fn.get("name") or ""
                        c["function"]["arguments"] += fn.get("arguments") or ""
                    if ch.get("finish_reason"):
                        acc["finish_reason"] = ch["finish_reason"]
        acc["tool_calls"] = [calls[i] for i in sorted(calls)]
        return acc

    # -- loop
    def _run(self, kw: dict, on_delta) -> NS:
        fns, limits = to_openai_tools(kw.get("tools"))
        oa_msgs = to_openai_messages(kw.get("system"), kw.get("messages") or [])
        fmt = (kw.get("output_config") or {}).get("format")
        used = {"web_search": 0, "web_fetch": 0}
        blocks: list[NS] = []
        usage = NS(input_tokens=0, output_tokens=0)
        stop = "end_turn"
        for rnd in range(MAX_INTERNAL_ROUNDS):
            res = self._post(self._payload(kw, oa_msgs, fns), on_delta)
            u = res["usage"] or {}
            usage.input_tokens += int(u.get("prompt_tokens") or 0)
            usage.output_tokens += int(u.get("completion_tokens") or 0)
            if res["reasoning"] or res["reasoning_details"]:
                blocks.append(NS(type="thinking", thinking=res["reasoning"],
                                 reasoning_details=res["reasoning_details"], round=rnd))
            text = res["content"] or ""
            if fmt and text:
                text = extract_json(text)
            if text:
                blocks.append(NS(type="text", text=text, round=rnd))
            web, client_calls = [], []
            for tc in res["tool_calls"]:
                fn = tc.get("function") or {}
                try:
                    args = json.loads(fn.get("arguments") or "{}")
                except ValueError:
                    args = {"_raw": fn.get("arguments")}
                if not isinstance(args, dict):
                    args = {"value": args}
                name = fn.get("name") or ""
                if name in WEB_TOOL_NAMES and name in limits:
                    web.append((tc.get("id"), name, args))
                else:
                    client_calls.append(NS(type="tool_use", id=tc.get("id"), name=name,
                                           input=args, round=rnd))
            for id_, name, args in web:
                blocks.append(NS(type="server_tool_use", id=id_, name=name, input=args, round=rnd))
                used[name] += 1
                if used[name] > limits[name]:
                    out = f"ERROR: {name} limit ({limits[name]}) reached for this turn."
                else:
                    out, add = self._web_tool(kw["model"], name, args, limits)
                    usage.input_tokens += add[0]
                    usage.output_tokens += add[1]
                blocks.append(NS(type="web_tool_result", tool_use_id=id_, content=out, round=rnd))
            blocks.extend(client_calls)
            fr = res["finish_reason"]
            if client_calls:
                stop = "tool_use"
                break
            if web:
                oa_msgs = to_openai_messages(kw.get("system"), kw.get("messages") or []) + \
                    _assistant_to_openai(blocks)
                stop = "pause_turn"   # if the round limit ends the loop here
                continue
            stop = {"length": "max_tokens", "content_filter": "refusal"}.get(fr, "end_turn")
            break
        return NS(content=blocks, stop_reason=stop, usage=usage, model=kw.get("model"))

    # -- server tools, run locally
    def _web_tool(self, model: str, name: str, args: dict, limits: dict) -> tuple[str, tuple[int, int]]:
        try:
            if name == "web_search":
                return self._web_search(model, str(args.get("query", "")))
            return self._web_fetch(str(args.get("url", "")), limits.get("_fetch_chars", 80000)), (0, 0)
        except Exception as exc:
            return f"ERROR: {type(exc).__name__}: {str(exc)[:300]}", (0, 0)

    def _web_search(self, model: str, query: str) -> tuple[str, tuple[int, int]]:
        if not query.strip():
            return "ERROR: empty query", (0, 0)
        payload = {
            "model": model, "max_tokens": 3000, "reasoning": {"effort": "low"},
            "plugins": [{"id": "web", "max_results": 8}],
            "messages": [{"role": "user", "content": (
                f"Web search query: {query}\n\nList every search result you were given: "
                "title, exact URL, and a 1-2 sentence snippet of what that page says. "
                "No commentary, no results you were not given.")}],
        }
        res = self._post(payload, None)
        u = res["usage"] or {}
        return (res["content"] or "(no results)"), (int(u.get("prompt_tokens") or 0),
                                                    int(u.get("completion_tokens") or 0))

    def _web_fetch(self, url: str, max_chars: int) -> str:
        from .download import _Blocked, _get
        if not url.startswith(("http://", "https://")):
            return "ERROR: url must be an absolute http(s) URL"
        try:
            r = _get(url, self.allow_private, timeout=30)
        except _Blocked as exc:
            return f"ERROR: {exc}"
        with r:
            if r.status_code >= 400:
                return f"ERROR: HTTP {r.status_code}"
            ctype = r.headers.get("Content-Type", "").lower()
            data = b""
            for chunk in r.iter_content(65536):
                data += chunk
                if len(data) > FETCH_MAX_BYTES:
                    break
        if "pdf" in ctype or data[:5] == b"%PDF-":
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data))
            text = "\n".join((p.extract_text() or "") for p in reader.pages[:60])
        else:
            text = data.decode(r.encoding or "utf-8", errors="replace")
            if "html" in ctype or "<html" in text[:2000].lower():
                text = html_to_text(text)
        return f"URL: {r.url}\n\n{text[:max_chars]}"


def html_to_text(html: str) -> str:
    html = re.sub(r"(?is)<(script|style|noscript|svg|head)\b.*?</\1>", " ", html)
    html = re.sub(r'(?is)<a\b[^>]*href="([^"]+)"[^>]*>(.*?)</a>', r"\2 [\1]", html)
    html = re.sub(r"(?i)<(br|/p|/div|/li|/tr|/h\d)\b[^>]*>", "\n", html)
    text = re.sub(r"<[^>]+>", " ", html)
    import html as _h
    text = _h.unescape(text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    return re.sub(r"\n\s*\n+", "\n\n", text).strip()
