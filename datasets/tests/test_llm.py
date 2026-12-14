"""OpenRouter adapter (app/llm.py): request/response translation, local web tools."""
import json

from app import llm


class Resp:
    def __init__(self, data=None, lines=None, status=200):
        self.data, self.lines, self.status_code, self.text = data, lines or [], status, ""

    def json(self):
        return self.data

    def iter_lines(self, decode_unicode=True):
        yield from self.lines

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


class Session:
    def __init__(self, replies):
        self.replies, self.posts = list(replies), []

    def post(self, url, json=None, headers=None, timeout=None, stream=False):
        self.posts.append(json)
        return self.replies.pop(0)


def chat(content="", tool_calls=None, finish="stop", reasoning=None):
    return Resp({"choices": [{"finish_reason": finish, "message": {
        "content": content, "tool_calls": tool_calls, "reasoning": reasoning}}],
        "usage": {"prompt_tokens": 10, "completion_tokens": 5}})


def call(id_, name, args):
    return {"id": id_, "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}


TOOLS = [{"type": "web_search_20260209", "name": "web_search", "max_uses": 1},
         {"name": "record_dataset", "description": "save", "input_schema": {"type": "object"}}]


def test_web_search_runs_inside_and_client_tool_returns():
    s = Session([chat(tool_calls=[call("w1", "web_search", {"query": "mimic"})], finish="tool_calls"),
                 chat("1. MIMIC — https://physionet.org/mimic"),
                 chat("found", [call("c1", "record_dataset", {"title": "MIMIC"})], "tool_calls")])
    c = llm.OpenRouterClient("k", session=s)
    r = c.beta.messages.create(model="deepseek/deepseek-v4-flash", system="sys", tools=TOOLS,
                               output_config={"effort": "medium"},
                               messages=[{"role": "user", "content": "go"}])
    assert r.stop_reason == "tool_use"
    assert [b.type for b in r.content] == ["server_tool_use", "web_tool_result", "text", "tool_use"]
    assert r.content[-1].input == {"title": "MIMIC"} and r.usage.input_tokens == 30
    first, search, second = s.posts
    assert first["model"] == "deepseek/deepseek-v4-flash" and first["reasoning"] == {"effort": "medium"}
    assert first["messages"][0] == {"role": "system", "content": "sys"}
    assert {t["function"]["name"] for t in first["tools"]} == {"web_search", "record_dataset"}
    assert search["plugins"][0]["id"] == "web"
    assert [m["role"] for m in second["messages"]] == ["system", "user", "assistant", "tool"]
    # Round trip: the caller appends content + tool results; ordering stays valid.
    msgs = [{"role": "user", "content": "go"}, {"role": "assistant", "content": r.content},
            {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "c1",
                                          "content": "ok", "is_error": True},
                                         {"type": "text", "text": "5 min left"}]}]
    out = llm.to_openai_messages(None, msgs)
    assert [m["role"] for m in out] == ["user", "assistant", "tool", "assistant", "tool", "user"]
    assert out[2]["tool_call_id"] == "w1" and out[4] == {
        "role": "tool", "tool_call_id": "c1", "content": "ERROR: ok"}


def test_web_tool_limit_and_structured_output():
    s = Session([chat("```json\n{\"a\": 1}\n```")])
    c = llm.OpenRouterClient("k", session=s)
    r = c.beta.messages.create(model="m", messages=[{"role": "user", "content": "x"}],
                               output_config={"effort": "max", "format": {
                                   "type": "json_schema", "schema": {"type": "object"}}})
    assert json.loads(r.content[0].text) == {"a": 1} and r.stop_reason == "end_turn"
    assert s.posts[0]["response_format"]["type"] == "json_schema"
    assert s.posts[0]["reasoning"] == {"effort": "high"}
    s = Session([chat(tool_calls=[call("w1", "web_search", {"query": "a"}),
                                  call("w2", "web_search", {"query": "b"})], finish="tool_calls"),
                 chat("results"), chat("done", finish="length")])
    r = llm.OpenRouterClient("k", session=s).create(model="m", tools=TOOLS,
                                                     messages=[{"role": "user", "content": "x"}])
    results = [b.content for b in r.content if b.type == "web_tool_result"]
    assert "limit" in results[1] and r.stop_reason == "max_tokens"


def test_streaming_deltas():
    lines = ["data: " + json.dumps({"choices": [{"delta": {"reasoning": "hm"}}]}),
             "data: " + json.dumps({"choices": [{"delta": {"content": "hi"}}]}),
             "data: " + json.dumps({"choices": [{"delta": {"tool_calls": [
                 {"index": 0, "id": "t1", "function": {"name": "submit", "arguments": "{\"x\""}}]}}]}),
             "data: " + json.dumps({"choices": [{"delta": {"tool_calls": [
                 {"index": 0, "function": {"arguments": ": 2}"}}]}, "finish_reason": "tool_calls"}],
                 "usage": {"prompt_tokens": 3, "completion_tokens": 4}}),
             "data: [DONE]"]
    seen = []
    c = llm.OpenRouterClient("k", session=Session([Resp(lines=lines)]))
    r = c.create_streaming(lambda k, t: seen.append((k, t)), model="m",
                           messages=[{"role": "user", "content": "x"}])
    assert seen == [("thinking", "hm"), ("text", "hi")]
    assert r.stop_reason == "tool_use" and r.content[-1].input == {"x": 2}
    assert r.usage.output_tokens == 4


def test_html_to_text():
    t = llm.html_to_text('<html><script>x()</script><p>Hello <a href="/d.csv">data</a></p></html>')
    assert "x()" not in t and "Hello data [/d.csv]" in t
