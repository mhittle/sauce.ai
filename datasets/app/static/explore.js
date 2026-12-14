// Explore: per-dataset exploration page built from a fixed view library.
// The spec (which views, configured how) comes from /api/explore/{id}; each
// view type below renders the same way on every dataset.
/* global $, el, api, banner, ACCESS_LABEL, escapeHtml */

const EX = { id: null, data: null, poll: null, hpoll: null };
const tokenKey = "pahlEditToken";
const C = { ink: "#0A0A0B", muted: "#5C5C62", line: "#DEDEDA", accent: "#2433D9",
            palette: ["#2433D9", "#D9480F", "#1F7A3A", "#9A6400", "#7A2CBF", "#0F7C8C", "#B3261E", "#5C5C62"] };

function exploreAvailable(ds) {
  if (ds.explore_status === "unavailable") return null;
  if (/huggingface\.co\/datasets\//.test(ds.url || "") || (ds.download_urls || []).some(u => /huggingface\.co\/datasets\//.test(u))) return "huggingface";
  if (/physionet\.org\/content\//.test(ds.url || "") && ds.access_type === "open") return "physionet";
  if (/cancerimagingarchive\.net/.test(ds.url || "") && ds.access_type === "open") return "tcia";
  if (/openneuro\.org\/datasets\/ds\d{6}/.test(ds.url || "") && ["open", "unknown"].includes(ds.access_type)) return "openneuro";
  if ((ds.files || []).some(f => f.status === "downloaded")) return "files";
  if (["open", "unknown"].includes(ds.access_type)) return "acquire";
  return null;
}

async function exApi(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  try { const t = localStorage.getItem(tokenKey); if (t) headers["X-Edit-Token"] = t; } catch {}
  try {
    return await api(path, { ...opts, headers });
  } catch (e) {
    if (String(e.message).includes("edit token")) {
      const t = prompt("This action needs the editor token:");
      if (t) { try { localStorage.setItem(tokenKey, t); } catch {} return exApi(path, opts); }
    }
    throw e;
  }
}

async function loadExplore(id) {
  EX.id = id;
  clearTimeout(EX.poll);
  clearTimeout(EX.hpoll);
  const box = $("#explore");
  const d = await api(`/api/explore/${encodeURIComponent(id)}`);
  EX.data = d;
  const ds = d.dataset;
  const head = el("div", { class: "ex-head" });
  const back = el("a", { href: `#/dataset/${encodeURIComponent(id)}` }, "← Dataset");
  head.append(back, el("h2", {}, `Explore: ${ds.title}`));
  const sub = el("p", { class: "muted small" });
  sub.textContent = [ds.source, ACCESS_LABEL[ds.access_type], d.version ? `version ${d.version}` : "",
    d.source && d.source.via ? `data via ${d.source.via}` : ""].filter(Boolean).join(" · ");
  head.append(sub);
  const parts = [head];

  if (d.busy || d.status === "building") {
    const p = el("div", { class: "panel" });
    p.append(el("h3", {}, "Building the explore page…"));
    p.append(el("p", { class: "muted small" }, "Fetching a sample of the data, reading its structure, and composing views. This takes from a few seconds to a few minutes."));
    const log = el("pre", { class: "log" }, ((d.job && d.job.log) || []).join("\n") || "starting…");
    p.append(log);
    parts.push(p);
    box.replaceChildren(...parts);
    EX.poll = setTimeout(() => { if (location.hash.startsWith(`#/explore/${id}`)) loadExplore(id).catch(e => banner(e.message)); }, 2500);
    return;
  }
  if (!d.spec) {
    const p = el("div", { class: "panel" });
    if (d.status === "unavailable") {
      p.append(el("h3", {}, ""));
      p.append(el("p", { class: "small" }, d.error || ""));
    } else if (d.status === "failed") {
      p.append(el("h3", {}, "Couldn't build an explore page"));
      p.append(el("p", { class: "small" }, d.error || "Unknown error."));
    } else {
      p.append(el("h3", {}, "No explore page yet"));
    }
    const av = d.availability || {};
    if (!av.available) {
      if (d.status === "unavailable") p.firstChild.textContent = "This dataset needs access before it can be explored";
      else p.append(el("p", { class: "small" }, av.reason || "This dataset can't be explored yet."));
      p.append(el("h3", {}, "How to get access"));
      p.append(el("pre", { class: "instructions" }, ds.access_instructions || "See the source page."));
      const src = el("p", { class: "small" }); src.append(el("a", { href: ds.url, target: "_blank", rel: "noopener" }, "Source page →")); p.append(src);
      if (d.status === "unavailable") {
        const again = el("button", { class: "btn link small" }, "Look for open files again");
        again.onclick = async () => { try { await exApi(`/api/explore/${encodeURIComponent(EX.id)}/build`, { method: "POST" }); loadExplore(EX.id); } catch (e) { banner(e.message); } };
        p.append(again);
      }
    } else {
      const how = { huggingface: "read samples through the Hugging Face API", physionet: "stream records from PhysioNet",
                    tcia: "fetch a spread of DICOM series through the TCIA API and render them",
                    openneuro: "fetch EEG recordings or anatomical MRI from OpenNeuro's open bucket",
                    files: "read the files already downloaded", acquire: "look for direct download links and fetch a sample (capped)" }[av.via];
      p.append(el("p", { class: "small" }, `Building will ${how}, then ${d.llm ? "have Claude compose views for this dataset" : "set up default views"}. The page is saved for everyone.`));
      const b = el("button", { class: "btn" }, d.status === "failed" ? "Try again" : "Build explore page");
      b.onclick = async () => { b.disabled = true; try { await exApi(`/api/explore/${encodeURIComponent(id)}/build`, { method: "POST" }); loadExplore(id); } catch (e) { banner(e.message); b.disabled = false; } };
      p.append(b);
    }
    parts.push(p);
    box.replaceChildren(...parts);
    return;
  }

  const spec = d.spec;
  const layout = el("div", { class: "ex-layout" });
  const main = el("div", { class: "ex-main" });
  const hypBox = el("div", { class: "cosci-box" });
  const row = el("div", { class: "ex-head-row" });
  row.append(head.querySelector("h2"), coScientistMenu(id, d, hypBox));
  head.insertBefore(row, sub);
  main.append(hypBox);
  loadHypotheses(id, hypBox);
  if (spec.summary) main.append(el("p", { class: "ex-summary" }, spec.summary));
  const ctx = { id, probe: (d.source && d.source.probe) || {}, series: spec.series };
  for (const panel of spec.panels) {
    const card = el("section", { class: `panel ex-panel ex-${panel.type}` });
    card.append(el("h3", {}, panel.title));
    if (panel.description) card.append(el("p", { class: "muted small" }, panel.description));
    const body = el("div", { class: "ex-body" });
    card.append(body);
    main.append(card);
    const fn = VIEWS[panel.type];
    if (fn) fn(body, panel.params || {}, ctx).catch(e => body.append(el("p", { class: "compat-warn" }, `Couldn't load: ${e.message}`)));
  }
  layout.append(main, sidePanel(d));
  parts.push(layout);
  box.replaceChildren(...parts);
}

function chatPanel(d) {
  const p = el("div", { class: "panel ex-chat" });
  p.append(el("h3", {}, "Chat with this dataset"));
  p.append(el("p", { class: "muted small" }, "Ask questions about the data, e.g. “how does systolic pressure differ by hypertension stage?”, “which labels are rare?”, “what could explain the difference between these groups?”. Answers come from queries on the data sample."));
  const log = el("div", { class: "ex-chat-log" });
  const key = `pahlChat:${EX.id}`;
  let history = [];
  try { history = JSON.parse(sessionStorage.getItem(key) || "[]"); } catch {}
  const render = () => {
    log.replaceChildren(...history.map(h => { const m = el("div", { class: `ex-msg ex-${h.role}` }); if (h.role === "assistant") m.innerHTML = miniMarkdown(h.content); else m.textContent = h.content; return m; }));
    log.scrollTop = log.scrollHeight;
  };
  const ta = el("textarea", { rows: "3", placeholder: "Ask about this dataset…" });
  const send = el("button", { class: "btn" }, "Ask");
  const clear = el("button", { class: "btn link small" }, "Clear");
  async function ask() {
    const q = ta.value.trim();
    if (!q) return;
    history.push({ role: "user", content: q }); ta.value = ""; render();
    send.disabled = true; send.textContent = "Thinking…";
    try {
      const r = await exApi(`/api/explore/${encodeURIComponent(EX.id)}/chat`, { method: "POST", body: JSON.stringify({ messages: history.slice(-12) }) });
      history.push({ role: "assistant", content: r.answer + (r.tools_used && r.tools_used.length ? `\n\n_(queried: ${[...new Set(r.tools_used)].join(", ")})_` : "") });
    } catch (e) { history.push({ role: "assistant", content: `Error: ${e.message}` }); }
    try { sessionStorage.setItem(key, JSON.stringify(history.slice(-30))); } catch {}
    send.disabled = false; send.textContent = "Ask"; render();
  }
  send.onclick = ask;
  ta.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(); } });
  clear.onclick = () => { history = []; try { sessionStorage.removeItem(key); } catch {} render(); };
  if (!d.llm) { ta.disabled = true; send.disabled = true; }
  p.append(log, ta, send, clear);
  render();
  return p;
}

function sidePanel(d) {
  const side = el("aside", { class: "ex-side" });
  side.append(chatPanel(d));
  const p = el("div", { class: "panel" });
  p.append(el("h3", {}, "Change this page"));
  p.append(el("p", { class: "muted small" }, "Ask for new views or changes, e.g. “group images by view position”, “spaghetti of accel_z for falls vs walking, 5 s around the event”. Requests the view library can't do yet are logged as tool requests."));
  const ta = el("textarea", { rows: "4", placeholder: "Describe a change or a new exploration tool…" });
  const go = el("button", { class: "btn" }, "Apply");
  const out = el("div", { class: "small ex-reply" });
  if (d.spec.reply) out.textContent = d.spec.reply;
  go.onclick = async () => {
    const prompt = ta.value.trim();
    if (prompt.length < 3) return;
    go.disabled = true; go.textContent = "Working…";
    try {
      const r = await exApi(`/api/explore/${encodeURIComponent(EX.id)}/edit`, { method: "POST", body: JSON.stringify({ prompt }) });
      ta.value = "";
      await loadExplore(EX.id);
      const o = document.querySelector(".ex-reply");
      if (o) o.textContent = r.reply || "Updated.";
    } catch (e) { banner(e.message); go.disabled = false; go.textContent = "Apply"; }
  };
  if (!d.llm) { ta.disabled = true; go.disabled = true; out.textContent = "Editing needs OPENROUTER_API_KEY on the server."; }
  p.append(ta, go, out);
  side.append(p);

  if ((d.history || []).length) {
    const h = el("div", { class: "panel" });
    h.append(el("h3", {}, "History"));
    for (const v of d.history) {
      const row = el("div", { class: "link-row small" });
      row.append(el("b", {}, `v${v.version} `), document.createTextNode(v.prompt || "initial page"));
      if (v.version !== d.version) {
        const r = el("button", { class: "btn link" }, " restore");
        r.onclick = async () => { await exApi(`/api/explore/${encodeURIComponent(EX.id)}/revert/${v.version}`, { method: "POST" }); loadExplore(EX.id); };
        row.append(r);
      }
      h.append(row);
    }
    side.append(h);
  }
  if ((d.requests || []).length) {
    const q = el("div", { class: "panel" });
    q.append(el("h3", {}, "Requested tools"));
    for (const r of d.requests) q.append(el("div", { class: "link-row small" }, r.request));
    side.append(q);
  }
  const rb = el("button", { class: "btn link small" }, "Rebuild from the data");
  rb.onclick = async () => { if (!confirm("Re-fetch the sample and recompose the page? Edits are kept in History.")) return; await exApi(`/api/explore/${encodeURIComponent(EX.id)}/build`, { method: "POST" }); loadExplore(EX.id); };
  side.append(rb);
  return side;
}

// ------------------------------------------------------------------ charts
function hiDpiCanvas(w, h) {
  const c = el("canvas");
  const r = window.devicePixelRatio || 1;
  c.width = w * r; c.height = h * r; c.style.width = "100%"; c.style.maxWidth = `${w}px`; c.style.height = `${h}px`;
  const g = c.getContext("2d"); g.scale(r, r);
  return [c, g];
}

function extent(arrs) {
  let lo = Infinity, hi = -Infinity;
  for (const a of arrs) for (const v of a) if (v != null && isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (!isFinite(lo)) return [0, 1];
  if (lo === hi) return [lo - 1, hi + 1];
  const pad = (hi - lo) * 0.05;
  return [lo - pad, hi + pad];
}

function drawLine(g, vals, x0, y0, w, h, [lo, hi], color, width = 1, alpha = 1) {
  g.save(); g.globalAlpha = alpha; g.strokeStyle = color; g.lineWidth = width; g.beginPath();
  let started = false;
  vals.forEach((v, i) => {
    if (v == null) { started = false; return; }
    const x = x0 + (i / Math.max(1, vals.length - 1)) * w, y = y0 + h - ((v - lo) / (hi - lo)) * h;
    if (started) g.lineTo(x, y); else { g.moveTo(x, y); started = true; }
  });
  g.stroke(); g.restore();
}

function barChart(counts, { color = C.accent, max = 30 } = {}) {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, max);
  const top = Math.max(1, ...entries.map(e => e[1]));
  const wrap = el("div", { class: "ex-bars" });
  for (const [k, v] of entries) {
    const row = el("div", { class: "ex-bar" });
    row.append(el("span", { class: "ex-bar-label", title: k }, k || "(blank)"));
    const track = el("span", { class: "ex-bar-track" });
    const fill = el("span", { class: "ex-bar-fill" }); fill.style.width = `${(v / top) * 100}%`; fill.style.background = color;
    track.append(fill);
    row.append(track, el("span", { class: "ex-bar-n" }, v.toLocaleString()));
    wrap.append(row);
  }
  return wrap;
}

function legend(items) {
  const l = el("div", { class: "ex-legend" });
  items.forEach(([name, color]) => { const s = el("span"); const sw = el("i"); sw.style.background = color; s.append(sw, document.createTextNode(name)); l.append(s); });
  return l;
}

// ------------------------------------------------------------------ views
const VIEWS = {
  async label_distribution(body, p, ctx) {
    const r = await api(`/api/explore/${ctx.id}/distribution?field=${encodeURIComponent(p.field || "label")}`);
    body.append(barChart(r.groups[0].counts));
  },

  async histogram(body, p, ctx) {
    const q = new URLSearchParams({ field: p.field, bins: p.bins || 20 });
    if (p.group_by) q.set("group_by", p.group_by);
    const r = await api(`/api/explore/${ctx.id}/distribution?${q}`);
    if (r.type === "categorical") { body.append(barChart(r.groups[0].counts)); return; }
    const [cv, g] = hiDpiCanvas(640, 200);
    const n = r.edges.length - 1;
    const dens = r.groups.map(gr => gr.counts.map(c => c / Math.max(1, gr.n || gr.counts.reduce((a, b) => a + b, 0))));
    const top = Math.max(...dens.flat(), 1e-9);
    r.groups.forEach((gr, gi) => {
      const col = C.palette[gi % C.palette.length];
      g.strokeStyle = col; g.fillStyle = col; g.globalAlpha = r.groups.length > 1 ? 0.25 : 0.6;
      dens[gi].forEach((v, i) => { const x = 30 + (i / n) * 600, w = 600 / n, h = (v / top) * 170; g.fillRect(x, 185 - h, w - 1, h); });
    });
    g.globalAlpha = 1; g.fillStyle = C.muted; g.font = "11px Geist, sans-serif";
    g.fillText(String(r.edges[0]), 30, 198); const last = String(r.edges[n]); g.fillText(last, 630 - g.measureText(last).width, 198);
    body.append(cv);
    if (r.groups.length > 1) body.append(legend(r.groups.map((gr, i) => [`${gr.group} (n=${gr.n})`, C.palette[i % C.palette.length]])));
  },

  async group_summary(body, p, ctx) {
    const r = await api(`/api/explore/${ctx.id}/summary?group_by=${encodeURIComponent(p.group_by)}&fields=${encodeURIComponent((p.fields || []).join(","))}`);
    const t = el("table", { class: "dir ex-table" });
    const hr = el("tr"); hr.append(el("th", {}, r.group_by), el("th", { class: "num" }, "n"), ...r.fields.map(f => el("th", { class: "num" }, f)));
    t.append(el("thead")); t.tHead.append(hr);
    const tb = el("tbody");
    for (const row of r.rows) {
      const tr = el("tr"); tr.append(el("td", {}, row.group), el("td", { class: "num" }, row.n));
      for (const f of r.fields) { const v = row[f]; tr.append(el("td", { class: "num" }, v && v.mean != null ? `${fmt(v.mean)} ± ${fmt(v.sd)}` : "")); }
      tb.append(tr);
    }
    t.append(tb);
    const w = el("div", { class: "table-wrap" }); w.append(t); body.append(w);
  },

  async record_table(body, p, ctx) {
    let offset = 0;
    const wrap = el("div", { class: "table-wrap" });
    const pager = el("div", { class: "pager" });
    const prev = el("button", { class: "btn link" }, "← Previous"), next = el("button", { class: "btn link" }, "Next →"), info = el("span", { class: "muted small" });
    pager.append(prev, info, next);
    body.append(wrap, pager);
    async function load() {
      const q = new URLSearchParams({ offset, length: 25 });
      if (p.columns && p.columns.length) q.set("columns", p.columns.join(","));
      const r = await api(`/api/explore/${ctx.id}/rows?${q}`);
      const cols = r.columns || Object.keys(r.rows[0] || {});
      const t = el("table", { class: "dir ex-table" });
      const hr = el("tr"); cols.forEach(c => hr.append(el("th", {}, c)));
      t.append(el("thead")); t.tHead.append(hr);
      const tb = el("tbody");
      r.rows.forEach(row => { const tr = el("tr"); cols.forEach(c => tr.append(el("td", {}, row[c] == null ? "" : String(row[c]).slice(0, 80)))); tb.append(tr); });
      t.append(tb);
      wrap.replaceChildren(t);
      info.textContent = r.total ? `${offset + 1}–${offset + r.rows.length} of ${r.total.toLocaleString()}` : "";
      prev.disabled = offset <= 0; next.disabled = !r.total || offset + 25 >= r.total;
    }
    prev.onclick = () => { offset = Math.max(0, offset - 25); load(); };
    next.onclick = () => { offset += 25; load(); };
    await load();
  },

  async notes(body, p) {
    const div = el("div", { class: "ex-notes" });
    div.innerHTML = miniMarkdown(p.text || "");
    body.append(div);
  },

  async image_gallery(body, p, ctx) {
    const groupBy = p.group_by;
    let groups = [null];
    if (groupBy) {
      try {
        const r = await api(`/api/explore/${ctx.id}/distribution?field=${encodeURIComponent(groupBy)}`);
        groups = Object.entries(r.groups[0].counts).sort((a, b) => b[1] - a[1]).slice(0, 12);
      } catch { groups = [null]; }
    }
    const tabs = el("div", { class: "seg ex-tabs" });
    const grid = el("div", { class: "ex-grid" });
    const more = el("button", { class: "btn link" }, "More");
    body.append(tabs, grid, more);
    let cur = null, offset = 0, rows = [];
    const per = p.per_group || 24;
    async function load(reset) {
      if (reset) { offset = 0; rows = []; grid.replaceChildren(); }
      const q = new URLSearchParams({ offset, length: per });
      if (groupBy && cur != null) q.set("where", `${groupBy}:${cur}`);
      const r = await api(`/api/explore/${ctx.id}/rows?${q}`);
      const start = rows.length;
      rows.push(...r.rows);
      r.rows.forEach((row, i) => {
        const src = row[p.image_field || "image"];
        if (!src) return;
        const fig = el("figure", { class: "ex-thumb" });
        const img = el("img", { loading: "lazy", alt: "" }); img.src = src;
        fig.append(img);
        if (p.mask_field && row[p.mask_field]) fig.append(el("span", { class: "ex-has-mask", title: "has mask" }, "mask"));
        fig.onclick = () => lightbox(rows, start + i, p, groupBy);
        grid.append(fig);
      });
      offset += r.rows.length;
      more.classList.toggle("hidden", r.rows.length < per);
    }
    groups.forEach((gEntry, i) => {
      const short = gEntry && (gEntry[0].length <= 3 || gEntry[0] === "(blank)");
      const b = el("button", {}, gEntry ? `${short ? `${groupBy}: ` : ""}${gEntry[0]} (${gEntry[1].toLocaleString()})` : "All");
      b.onclick = () => { tabs.querySelectorAll("button").forEach(x => x.classList.remove("on")); b.classList.add("on"); cur = gEntry ? gEntry[0] : null; load(true).catch(e => grid.append(el("p", { class: "compat-warn" }, e.message))); };
      tabs.append(b);
      if (i === 0) b.classList.add("on");
    });
    cur = groups[0] ? groups[0][0] : null;
    more.onclick = () => load(false);
    await load(true);
  },

  async signal_viewer(body, p, ctx) {
    const labels = Object.keys(ctx.probe.labels || {});
    const bar = el("div", { class: "dev-controls" });
    const labSel = el("select"); labSel.append(el("option", { value: "" }, "All records"));
    labels.forEach(l => labSel.append(el("option", { value: l }, `with ${l}`)));
    const recSel = el("select");
    const winSel = el("select"); [2, 5, 10, 30, 60, 300].forEach(s => winSel.append(el("option", { value: s }, `${s} s`)));
    winSel.value = String(p.window_sec || 10);
    const prev = el("button", { class: "btn secondary" }, "◀"), next = el("button", { class: "btn secondary" }, "▶");
    const info = el("span", { class: "muted small" });
    bar.append(labSel, recSel, winSel, prev, next, info);
    const plot = el("div", { class: "ex-signal" });
    body.append(bar, plot);
    let start = 0, recSeconds = 0;
    async function loadRecords() {
      const r = await api(`/api/explore/${ctx.id}/records${labSel.value ? `?label=${encodeURIComponent(labSel.value)}` : ""}`);
      recSel.replaceChildren(...r.records.slice(0, 500).map(x => el("option", { value: x.id }, `${x.id}${x.labels && x.labels.length ? ` · ${x.labels.slice(0, 4).join(", ")}` : ""}`)));
      start = 0;
      if (r.records.length) await draw().catch(skipOnError); else plot.replaceChildren(el("p", { class: "muted" }, "No records match."));
    }
    async function draw() {
      const dur = +winSel.value;
      const q = new URLSearchParams({ record: recSel.value, start, dur });
      if (p.channels && p.channels.length) q.set("channels", p.channels.join(","));
      const r = await api(`/api/explore/${ctx.id}/signal?${q}`);
      recSeconds = r.record_seconds || 0;
      info.textContent = `${fmt(r.start)}–${fmt(r.start + r.dur)} s of ${fmt(recSeconds)} s${r.fs ? ` · ${r.fs} Hz` : ""}`;
      const W = 900, rowH = 110, H = rowH * r.channels.length + 24;
      const [cv, g] = hiDpiCanvas(W, H);
      g.font = "11px Geist, sans-serif";
      r.channels.forEach((ch, i) => {
        const y0 = 4 + i * rowH, ext = extent([ch.values]);
        g.fillStyle = C.muted; g.fillText(`${ch.name}${ch.unit ? ` (${ch.unit})` : ""}`, 4, y0 + 10);
        drawLine(g, ch.values, 60, y0 + 6, W - 70, rowH - 14, ext, C.ink, 1);
      });
      // Annotations: vertical ticks with labels; label changes drawn stronger.
      let prevLab = null;
      for (const a of r.annotations) {
        const x = 60 + ((a.t - r.start) / r.dur) * (W - 70);
        const change = a.label !== prevLab; prevLab = a.label;
        g.strokeStyle = change ? C.accent : "rgba(36,51,217,.25)"; g.lineWidth = change ? 1.5 : 1;
        g.beginPath(); g.moveTo(x, 4); g.lineTo(x, H - 18); g.stroke();
        if (change || r.annotations.length < 60) { g.fillStyle = C.accent; g.fillText(a.label || a.symbol, x + 2, H - 6); }
      }
      plot.replaceChildren(cv);
    }
    labSel.onchange = () => loadRecords().catch(e => banner(e.message));
    recSel.onchange = () => { start = 0; draw().catch(skipOnError); };
    // Records with annotations only (no signal): say so and move to the next one.
    function skipOnError(e) {
      if (/no signal/.test(e.message) && recSel.selectedIndex < recSel.options.length - 1) {
        recSel.selectedIndex += 1; start = 0; return draw().catch(skipOnError);
      }
      plot.replaceChildren(el("p", { class: "compat-warn" }, e.message));
    }
    winSel.onchange = () => draw().catch(e => banner(e.message));
    prev.onclick = () => { start = Math.max(0, start - +winSel.value); draw(); };
    next.onclick = () => { start = Math.min(Math.max(0, recSeconds - +winSel.value), start + +winSel.value); draw(); };
    await loadRecords();
  },

  async spaghetti(body, p, ctx) {
    let labels = (p.labels && p.labels.length) ? p.labels : Object.keys(ctx.probe.labels || {}).slice(0, 4);
    if (!labels.length && ctx.series && ctx.series.label_col) {
      const d = await api(`/api/explore/${ctx.id}/distribution?field=${encodeURIComponent(ctx.series.label_col)}`);
      labels = Object.entries(d.groups[0].counts).sort((a, b) => b[1] - a[1]).slice(0, 4).map(e => e[0]);
    }
    if (!labels.length) labels = [""];
    const wrap = el("div", { class: "ex-small-multiples" });
    body.append(el("p", { class: "muted small" }, `${p.channel || "first channel"}: individual records (thin) with pooled mean ± SD (bold, band); ${p.window_sec || 10} s ${p.align === "start" ? "from the start" : "around the label's first occurrence"}. Shared y-axis.`), wrap);
    const results = await Promise.all(labels.map(l => api(`/api/explore/${ctx.id}/traces?${new URLSearchParams({ channel: p.channel || "", label: l, n: p.n_per_group || 12, window: p.window_sec || 10, align: p.align || "event" })}`).catch(e => ({ error: e.message }))));
    const ext = extent(results.filter(r => !r.error).flatMap(r => r.traces));
    results.forEach((r, i) => {
      const cell = el("div", { class: "ex-sm" });
      const color = C.palette[i % C.palette.length];
      cell.append(el("div", { class: "small" }, `${labels[i] || "all records"}${r.traces ? ` · n=${r.traces.length}` : ""}`));
      if (r.error || !r.traces.length) { cell.append(el("p", { class: "muted small" }, r.error || "No records with this label.")); wrap.append(cell); return; }
      const [cv, g] = hiDpiCanvas(420, 180);
      r.traces.forEach(t => drawLine(g, t, 8, 6, 404, 160, ext, color, 1, 0.22));
      const m = r.pooled.mean, sd = r.pooled.sd;
      g.save(); g.globalAlpha = 0.18; g.fillStyle = color; g.beginPath();
      m.forEach((v, j) => { const x = 8 + (j / (m.length - 1)) * 404, y = 6 + 160 - (((v ?? 0) + (sd[j] ?? 0) - ext[0]) / (ext[1] - ext[0])) * 160; j ? g.lineTo(x, y) : g.moveTo(x, y); });
      for (let j = m.length - 1; j >= 0; j--) { const x = 8 + (j / (m.length - 1)) * 404, y = 6 + 160 - (((m[j] ?? 0) - (sd[j] ?? 0) - ext[0]) / (ext[1] - ext[0])) * 160; g.lineTo(x, y); }
      g.closePath(); g.fill(); g.restore();
      drawLine(g, m, 8, 6, 404, 160, ext, color, 2.5, 1);
      g.fillStyle = C.muted; g.font = "10px Geist, sans-serif"; g.fillText(`0 s`, 8, 178); g.fillText(`${r.seconds} s`, 390, 178);
      cell.append(cv);
      wrap.append(cell);
    });
  },
};

// ------------------------------------------------------------------ image viewer
function lightbox(rows, i, p, groupBy) {
  const ov = el("div", { class: "ex-lightbox" });
  const stage = el("div", { class: "ex-stage" });
  const layer = el("div", { class: "ex-layer" });
  const img = el("img", { alt: "" }), mask = el("img", { alt: "", class: "ex-mask" });
  layer.append(img, mask); stage.append(layer);
  const bar = el("div", { class: "ex-lb-bar" });
  const title = el("span", { class: "small" });
  const showMask = el("input", { type: "checkbox" }); showMask.checked = true;
  const op = el("input", { type: "range", min: "0", max: "1", step: "0.05", value: "0.45" });
  const maskCtl = el("label", { class: "small" }); maskCtl.append(showMask, " overlay ", op);
  const prev = el("button", { class: "btn secondary" }, "◀"), next = el("button", { class: "btn secondary" }, "▶"), reset = el("button", { class: "btn secondary" }, "Fit"), close = el("button", { class: "btn" }, "Close");
  bar.append(title, maskCtl, prev, next, reset, close);
  ov.append(stage, bar);
  document.body.append(ov);
  let s = 1, tx = 0, ty = 0, drag = null;
  const apply = () => { layer.style.transform = `translate(${tx}px, ${ty}px) scale(${s})`; mask.style.opacity = showMask.checked ? op.value : 0; };
  function show(k) {
    i = (k + rows.length) % rows.length;
    const row = rows[i];
    img.src = row[p.image_field || "image"];
    const m = p.mask_field && row[p.mask_field];
    mask.classList.toggle("hidden", !m); if (m) mask.src = m;
    maskCtl.classList.toggle("hidden", !m);
    const meta = Object.entries(row).filter(([k, v]) => k !== p.image_field && k !== p.mask_field && v != null && typeof v !== "object" && !String(v).startsWith("http") && !String(v).startsWith("/api/")).map(([k, v]) => `${k}: ${v}`);
    title.textContent = `${i + 1}/${rows.length} · ${meta.join(" · ")}`;
    s = 1; tx = 0; ty = 0; apply();
  }
  stage.addEventListener("wheel", e => { e.preventDefault(); const f = e.deltaY < 0 ? 1.15 : 1 / 1.15; const r = stage.getBoundingClientRect(); const cx = e.clientX - r.left - r.width / 2 - tx, cy = e.clientY - r.top - r.height / 2 - ty; tx -= cx * (f - 1); ty -= cy * (f - 1); s = Math.min(20, Math.max(1, s * f)); if (s === 1) { tx = 0; ty = 0; } apply(); }, { passive: false });
  stage.addEventListener("pointerdown", e => { drag = [e.clientX - tx, e.clientY - ty]; stage.setPointerCapture(e.pointerId); });
  stage.addEventListener("pointermove", e => { if (drag) { tx = e.clientX - drag[0]; ty = e.clientY - drag[1]; apply(); } });
  stage.addEventListener("pointerup", () => { drag = null; });
  stage.addEventListener("dblclick", () => { s = s > 1 ? 1 : 3; if (s === 1) { tx = 0; ty = 0; } apply(); });
  showMask.onchange = apply; op.oninput = apply;
  prev.onclick = () => show(i - 1); next.onclick = () => show(i + 1); reset.onclick = () => { s = 1; tx = 0; ty = 0; apply(); };
  const key = e => { if (e.key === "Escape") done(); else if (e.key === "ArrowLeft") show(i - 1); else if (e.key === "ArrowRight") show(i + 1); };
  function done() { ov.remove(); document.removeEventListener("keydown", key); }
  close.onclick = done; document.addEventListener("keydown", key);
  show(i);
}

// ------------------------------------------------------------------ helpers
function fmt(v) { if (v == null) return ""; const a = Math.abs(v); return a >= 1000 ? Math.round(v).toLocaleString() : a >= 10 ? v.toFixed(1) : v.toFixed(3).replace(/0+$/, "").replace(/\.$/, ""); }

function miniMarkdown(md) {
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const links = s => s
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)"'<>]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<>)"']+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  const inline = s => links(esc(s)).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`(.+?)`/g, "<code>$1</code>").replace(/(^|\s)_(.+?)_(?=\s|$)/g, "$1<i>$2</i>");
  const out = []; let list = null;
  for (const line of md.split("\n")) {
    const m = line.match(/^\s*(?:[-*]|\d+\.)\s+(.*)/);
    if (m) { if (!list) { list = []; } list.push(`<li>${inline(m[1])}</li>`); continue; }
    if (list) { out.push(`<ul>${list.join("")}</ul>`); list = null; }
    const h = line.match(/^#+\s+(.*)/);
    if (h) out.push(`<h4>${inline(h[1])}</h4>`); else if (line.trim()) out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push(`<ul>${list.join("")}</ul>`);
  return out.join("");
}


// ---------------------------------------------------------------- Co-Scientist
// Generate: a generator agent proposes 10 hypotheses from the data, linked
// papers and the web; a reviewer agent scores them and picks 5. Test is not
// built yet.
document.addEventListener("click", e => { if (EX.cosciClose) EX.cosciClose(e); });
const SCORE_LABELS = { feasibility: "Feasibility", value: "Value", novelty: "Novelty", rigor: "Rigor" };

function coScientistMenu(id, d, box) {
  const wrap = el("div", { class: "cosci" });
  const btn = el("button", { class: "cosci-btn", "aria-haspopup": "menu", "aria-expanded": "false" });
  btn.append(el("span", { class: "cosci-spark", "aria-hidden": "true" }, "✦"), el("span", {}, "Co-Scientist"),
             el("span", { class: "cosci-caret", "aria-hidden": "true" }, "▾"));
  const menu = el("div", { class: "cosci-menu hidden", role: "menu" });
  const opt = (title, desc, disabled) => {
    const b = el("button", { class: "cosci-opt", role: "menuitem" });
    if (disabled) { b.disabled = true; b.setAttribute("aria-disabled", "true"); b.title = "Coming soon"; }
    b.append(el("b", {}, title), el("span", {}, desc));
    return b;
  };
  const gen = opt("Generate Hypotheses", "An agent studies the data, linked papers and the web and proposes 10. A reviewer agent scores them and picks the best 5.");
  const test = opt("Test Hypotheses", "Coming soon", true);
  menu.append(gen, test);
  const close = () => { menu.classList.add("hidden"); btn.setAttribute("aria-expanded", "false"); };
  btn.onclick = e => {
    e.stopPropagation();
    const open = menu.classList.toggle("hidden") === false;
    btn.setAttribute("aria-expanded", String(open));
  };
  EX.cosciClose = e => { if (!wrap.contains(e.target)) close(); };
  wrap.addEventListener("keydown", e => { if (e.key === "Escape") { close(); btn.focus(); } });
  gen.onclick = async () => {
    close();
    if (!d.llm) { banner("Co-Scientist needs an Anthropic API key on the server."); return; }
    gen.disabled = true;
    try {
      await exApi(`/api/explore/${encodeURIComponent(id)}/hypotheses`, { method: "POST" });
      await loadHypotheses(id, box);
      box.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) { banner(e.message); } finally { gen.disabled = false; }
  };
  wrap.append(btn, menu);
  return wrap;
}

async function loadHypotheses(id, box) {
  clearTimeout(EX.hpoll);
  let r;
  try { r = await api(`/api/explore/${encodeURIComponent(id)}/hypotheses`); } catch { return; }
  if (EX.id !== id) return;
  renderHypotheses(r, box);
  if (r.busy || r.status === "generating" || r.status === "reviewing") {
    EX.hpoll = setTimeout(() => { if (location.hash.startsWith(`#/explore/${id}`)) loadHypotheses(id, box); }, 1500);
  }
}

function hypLink(lit) {
  const li = el("li");
  if (/^https?:\/\//.test(lit.url || "")) li.append(el("a", { href: lit.url, target: "_blank", rel: "noopener noreferrer" }, lit.citation || lit.url));
  else li.textContent = lit.citation || "";
  return li;
}

function hypField(label, value) {
  if (!value || (Array.isArray(value) && !value.length)) return null;
  const f = el("div", { class: "hyp-field" });
  f.append(el("div", { class: "hyp-label" }, label));
  if (Array.isArray(value)) {
    const ul = el("ul");
    for (const v of value) ul.append(v instanceof Node ? v : el("li", {}, v));
    f.append(ul);
  } else f.append(el("p", {}, value));
  return f;
}

function scoreChips(scores) {
  const row = el("div", { class: "hyp-scores" });
  for (const [k, label] of Object.entries(SCORE_LABELS)) {
    const v = (scores || {})[k];
    const c = el("span", { class: "hyp-score", title: `${label}: ${v} of 5` });
    c.append(el("span", {}, label), el("b", {}, v == null ? "–" : `${v}/5`));
    row.append(c);
  }
  return row;
}

function renderHypotheses(r, box) {
  if (!r || r.status === "none") { box.replaceChildren(); return; }
  const running = r.busy || r.status === "generating" || r.status === "reviewing";
  if (running) {
    // Keep one panel across polls so the animation and typing don't restart.
    if (!box._running || !box.contains(box._running.panel)) {
      box._running = runningPanel(box);
      box.replaceChildren(box._running.panel);
    }
    box._running.update(r);
    return;
  }
  if (box._running && box.contains(box._running.panel) && r.status === "ready") {
    // Let the blocks fill the stage before the results appear.
    const rp = box._running;
    if (!rp.finishing) {
      rp.finishing = true;
      rp.finish(() => { if (box._running === rp) { box._running = null; renderHypotheses(r, box); } });
    }
    return;
  }
  box._running = null;
  const p = el("section", { class: "panel cosci-panel" });
  const head = el("div", { class: "cosci-panel-head" });
  head.append(el("h3", {}, "Co-Scientist · Hypotheses"));
  const hide = el("button", { class: "btn link small" }, "Hide");
  hide.onclick = () => box.replaceChildren();
  head.append(hide);
  p.append(head);
  const logLines = r.log || [];
  if (r.status === "failed") {
    p.append(el("p", { class: "small" }, `The run failed: ${r.error || "unknown error"}`));
    if (logLines.length) {
      const det = el("details"); det.append(el("summary", { class: "small" }, "Log"), el("pre", { class: "log" }, logLines.join("\n")));
      p.append(det);
    }
    box.replaceChildren(p);
    return;
  }
  const review = r.review || {};
  if (review.summary) p.append(el("p", { class: "cosci-summary" }, review.summary));
  const list = el("ol", { class: "hyp-list" });
  for (const h of r.selected || []) {
    const li = el("li", { class: "hyp" });
    const top = el("div", { class: "hyp-top" });
    top.append(el("span", { class: "hyp-rank" }, String(h.rank)), el("h4", {}, h.title));
    li.append(top);
    li.append(el("p", { class: "hyp-statement" }, h.statement));
    li.append(scoreChips(h.scores));
    const vars = [h.exposure && `Exposure: ${h.exposure}`, h.outcome && `Outcome: ${h.outcome}`,
                  (h.covariates || []).length ? `Adjust for: ${h.covariates.join(", ")}` : ""].filter(Boolean).join(" · ");
    for (const f of [hypField("Why the reviewer picked it", h.why), hypField("Rationale", h.rationale),
                     hypField("Evidence from the data", h.evidence), hypField("Variables", vars),
                     hypField("How to test it", h.test_plan), hypField("Data gaps", h.data_gaps),
                     hypField("Literature", (h.literature || []).map(hypLink)),
                     hypField("Reviewer critique", h.critique)]) if (f) li.append(f);
    list.append(li);
  }
  p.append(list);
  // All 10, with the reviewer's scores
  const det = el("details", { class: "hyp-all" });
  det.append(el("summary", { class: "small" }, `All ${(r.candidates || []).length} candidates and scores`));
  const tbl = el("table", { class: "hyp-table" });
  const thead = el("tr");
  for (const t of ["#", "Hypothesis", ...Object.values(SCORE_LABELS), "Total", "Critique"]) thead.append(el("th", {}, t));
  tbl.append(thead);
  const picked = new Set((review.selected || []).map(s => s.number));
  const byNum = Object.fromEntries((review.reviews || []).map(x => [x.number, x]));
  (r.candidates || []).forEach((c, i) => {
    const n = i + 1, rv = byNum[n] || {};
    const tr = el("tr", { class: picked.has(n) ? "picked" : "" });
    tr.append(el("td", {}, picked.has(n) ? `${n} ✓` : String(n)));
    const td = el("td"); td.append(el("b", {}, c.title), el("div", { class: "muted" }, c.statement)); tr.append(td);
    let total = 0;
    for (const k of Object.keys(SCORE_LABELS)) { total += rv[k] || 0; tr.append(el("td", { class: "num" }, rv[k] == null ? "–" : String(rv[k]))); }
    tr.append(el("td", { class: "num" }, String(total)), el("td", {}, rv.critique || ""));
    tbl.append(tr);
  });
  const scroll = el("div", { class: "table-scroll" }); scroll.append(tbl);
  det.append(scroll);
  p.append(det);
  const when = r.finished_at ? new Date(r.finished_at).toLocaleString() : "";
  p.append(el("p", { class: "muted small" }, `Generated ${when}${r.runs_ready > 1 ? ` · ${r.runs_ready} runs so far` : ""}. Observations come from a data sample; treat these as leads to test, not findings. Run again from the Co-Scientist menu.`));
  box.replaceChildren(p);
}


// While a run is going: what the agents are thinking, typed out as it
// streams in, over a field of falling blocks.
function runningPanel(box) {
  const panel = el("section", { class: "panel cosci-panel cosci-running" });
  const head = el("div", { class: "cosci-panel-head" });
  head.append(el("h3", {}, "Co-Scientist · Thinking"));
  const hide = el("button", { class: "btn link small" }, "Hide");
  hide.onclick = () => { box._running = null; box.replaceChildren(); };
  head.append(hide);
  const steps = el("ol", { class: "cosci-steps" });
  const s1 = el("li"), s2 = el("li", {}, "Reviewing and selecting 5");
  steps.append(s1, s2);
  const grid = el("div", { class: "cosci-run-grid" });
  const stageCol = el("figure", { class: "cosci-mural" });
  const stage = el("div", { class: "cosci-stage" });
  const canvas = el("canvas", { class: "cosci-canvas", role: "img", "aria-label": "A mural assembling from falling blocks" });
  const caption = el("figcaption", { class: "cosci-caption" }, "Today's mural: a mystery thinker, revealed when the hypotheses are ready.");
  stage.append(canvas);
  stageCol.append(stage, caption);
  const dream = el("div", { class: "cosci-dream", "aria-live": "off" });
  const who = el("div", { class: "cosci-who" });
  const text = el("div", { class: "cosci-thought" });
  const cursor = el("span", { class: "cosci-cursor", "aria-hidden": "true" });
  dream.append(who, text);
  grid.append(stageCol, dream);
  const note = el("p", { class: "muted small" }, "The agents query the data sample, the linked papers and the web. A run usually takes several minutes; you can leave the page and come back.");
  const det = el("details", { class: "small" });
  const logPre = el("pre", { class: "log" });
  det.append(el("summary", {}, "Activity log"), logPre);
  panel.append(head, steps, grid, note, det);
  let latest = null, clockSkew = 0;
  // Share of the run done, from the median phase lengths of past runs.
  // Slows near the end of each phase instead of overshooting.
  const soft = x => x < 0.85 ? x : 0.85 + 0.15 * (1 - Math.exp(-(x - 0.85) / 0.15));
  const progress = () => {
    if (!latest) return 0;
    const e = latest.expected || { generate: 300, review: 150 };
    const now = (Date.now() - clockSkew) / 1000, share = e.generate / (e.generate + e.review);
    if (latest.status === "generating") return share * soft((now - Date.parse(latest.started_at) / 1000) / e.generate);
    const rs = latest.reviewing_at ? Date.parse(latest.reviewing_at) / 1000 : now;
    return share + (1 - share) * soft((now - rs) / e.review);
  };
  const rain = blockRain(canvas, progress);
  let muralSet = false, revealed = false, portrait = null;
  const reveal = () => {
    if (revealed || !portrait) return;
    revealed = true;
    caption.replaceChildren(el("b", {}, portrait.name), document.createTextNode(` (${portrait.years}). ${portrait.blurb} `));
    const credit = el("a", { href: portrait.source, target: "_blank", rel: "noopener noreferrer", class: "muted" }, "Portrait: Wikimedia Commons, public domain");
    caption.append(credit);
  };
  rain.onLevel = level => { if (level > 0.93) reveal(); };

  // Typewriter: new characters (by the server's running count) queue up and
  // are typed at a pace that catches up when far behind.
  let shown = "", queue = "", lastSeq = 0, agent = null, typing = false;
  const MAX = 1400;
  const paint = () => {
    text.replaceChildren();
    const paras = shown.split(/\n{2,}/).filter(x => x.trim()).slice(-6);
    paras.forEach((para, i) => {
      const isTool = para.startsWith("→");
      const node = el(isTool ? "div" : "p", { class: isTool ? "cosci-tool" : "" }, para.trim());
      if (i === paras.length - 1 && !isTool) node.append(cursor);
      text.append(node);
    });
    if (!paras.length || paras[paras.length - 1].startsWith("→")) text.append(cursor);
  };
  const type = () => {
    if (!panel.isConnected) return;
    if (!queue) { typing = false; return; }
    typing = true;
    const n = Math.max(1, Math.ceil(queue.length / 40));
    shown = (shown + queue.slice(0, n)).slice(-MAX);
    queue = queue.slice(n);
    paint();
    setTimeout(type, 28);
  };
  const MUSINGS = ["Reading the data probe…", "Wondering what the labels really mean…", "Looking for structure in the noise…",
                   "Checking what has already been published…", "Weighing confounders…"];
  let musing = 0;
  const update = r => {
    latest = r;
    if (!muralSet) {
      muralSet = true;
      pickPortrait(r.id).then(p => { portrait = p; if (p) rain.setMural(`/static/portraits/${p.slug}.jpg`); });
    }
    if (r.now) clockSkew = Date.now() - Date.parse(r.now);
    const gen = r.status === "generating";
    s1.className = gen ? "active" : "done";
    s1.textContent = gen ? "Generating 10 hypotheses" : "Generated 10 hypotheses";
    s2.className = gen ? "" : "active";
    logPre.textContent = (r.log || []).slice(-20).join("\n") || "starting…";
    const live = r.live;
    if (live) {
      if (live.agent !== agent) { agent = live.agent; shown = ""; queue = ""; lastSeq = 0; }
      who.textContent = `${agent} is thinking`;
      const fresh = live.seq - lastSeq;
      if (fresh > 0) {
        queue += fresh <= live.text.length ? live.text.slice(-fresh) : live.text;
        lastSeq = live.seq;
        if (!typing) type();
      }
    } else if (!shown) {
      who.textContent = gen ? "Generator is starting" : "Reviewer is starting";
      text.replaceChildren(el("p", {}, MUSINGS[musing++ % MUSINGS.length]));
      text.lastChild.append(cursor);
    }
  };
  const finish = cb => {
    s1.className = "done"; s2.className = "done"; s2.textContent = "Selected 5";
    who.textContent = "Done";
    rain.finish(() => { reveal(); setTimeout(cb, 2600); });
  };
  return { panel, update, finish };
}

// Falling blocks paced to the run: tetrominoes drop, shatter into single
// blocks on impact (with the stack or with each other), tumble and bounce,
// settle into piles that slide down steep slopes. How full the stage gets
// follows the run's expected progress; finish() fills it the rest of the way.
// Murals rotate by run: famous and obscure thinkers, weighted to medicine.
let PORTRAITS = null;
async function pickPortrait(runId) {
  try {
    if (!PORTRAITS) PORTRAITS = (await api("/static/portraits/index.json")).portraits || [];
  } catch { PORTRAITS = []; }
  if (!PORTRAITS.length) return null;
  const n = PORTRAITS.length, step = 7 % n || 1;   // stride through the list
  return PORTRAITS[((runId || 0) * step) % n];
}

function blockRain(canvas, progress) {
  // Every block is planned before it falls: a piece reserves four cells on
  // the mural's rising skyline and each of its blocks already carries the
  // portrait colour of its cell. Pieces fall, shatter on impact, and the
  // fragments fly (damped spring, a little overshoot) into their own cells.
  // Nothing is recoloured after landing.
  const ctx = canvas.getContext("2d");
  const reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const FALLBACK = ["#2433D9", "#4B57E6", "#7C86EE", "#AEB4F5", "#0A0A0B", "#1F7A3A", "#D9480F", "#7A2CBF"];
  const SHAPES = [[[0, 0], [1, 0], [2, 0], [3, 0]], [[0, 0], [1, 0], [0, 1], [1, 1]], [[1, 0], [0, 1], [1, 1], [2, 1]],
                  [[0, 0], [0, 1], [1, 1], [2, 1]], [[2, 0], [0, 1], [1, 1], [2, 1]], [[1, 0], [2, 0], [0, 1], [1, 1]],
                  [[0, 0], [1, 0], [1, 1], [2, 1]]];
  const G = 34, K = 55, DAMP = 9;
  let W = 0, H = 0, cell = 8, cols = 0, rows = 0, grid = [], planned = [], settled = 0, reserved = 0;
  let pieces = [], bits = [], spawnIn = 0, last = 0, primed = false, finishing = null;
  let muralImg = null, mural = null;
  const api_ = { onLevel: null };
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = a => a[(Math.random() * a.length) | 0];
  const cap = () => cols * rows;

  function buildMural() {
    mural = null;
    if (!muralImg || !cols || !rows) return;
    const off = document.createElement("canvas");
    off.width = cols; off.height = rows;
    const o = off.getContext("2d");
    o.fillStyle = "#EFE9DD"; o.fillRect(0, 0, cols, rows);
    const s = Math.max(cols / muralImg.width, rows / muralImg.height) * 1.2;   // a little closer in
    const w = muralImg.width * s, h = muralImg.height * s;
    o.drawImage(muralImg, (cols - w) / 2, (rows - h) * 0.12, w, h);
    const px = o.getImageData(0, 0, cols, rows).data;
    mural = Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x) => {
      const i = (y * cols + x) * 4, j = rnd(-14, 14);
      const c = v => Math.max(0, Math.min(255, Math.round(v + j)));
      return `rgb(${c(px[i])},${c(px[i + 1])},${c(px[i + 2])})`;
    }));
  }
  const colorAt = (x, y) => (mural ? mural[y][x] : FALLBACK[(x * 7 + y * 3) % FALLBACK.length]);

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    W = canvas.clientWidth; H = canvas.clientHeight;
    if (!W || !H) return;
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    cell = Math.max(6, Math.round(W / 90));
    cols = Math.floor(W / cell); rows = Math.floor(H / cell);
    grid = Array.from({ length: rows }, () => Array(cols).fill(null));
    planned = Array(cols).fill(0);          // filled + reserved cells per column
    settled = 0; reserved = 0; pieces = []; bits = []; primed = false;
    buildMural();
  }

  // Reserve the next cell in column c (bottom-up).
  function reserve(c) {
    if (planned[c] >= rows) return null;
    const y = rows - 1 - planned[c]; planned[c]++; reserved++;
    return [c, y];
  }
  function settle(x, y, color) {
    grid[y][x] = { color, r: rnd(0.42, 0.56) };
    settled++;
  }
  const supported = (x, y) => y === rows - 1 || !!grid[y + 1][x];

  // Choose four cells close together on the lowest part of the skyline, so
  // the mural rises evenly with an organic edge.
  function planTargets() {
    const low = Math.min(...planned);
    if (low >= rows) return null;
    const cands = [];
    for (let c = 0; c < cols; c++) if (planned[c] <= low + 2) cands.push(c);
    const c0 = Math.max(0, Math.min(cols - 4, pick(cands) - 1));
    const out = [];
    for (let k = 0; k < 4; k++) {
      let best = -1;
      for (let c = c0; c < c0 + 4 && c < cols; c++) {
        if (planned[c] >= rows) continue;
        if (best < 0 || planned[c] < planned[best] || (planned[c] === planned[best] && Math.random() < 0.5)) best = c;
      }
      if (best < 0) break;
      out.push(reserve(best));
    }
    return out.length ? { c0, targets: out } : null;
  }

  function spawn() {
    const plan = planTargets();
    if (!plan) return false;
    let shape = pick(SHAPES);
    for (let k = (Math.random() * 4) | 0; k > 0; k--) shape = shape.map(([x, y]) => [-y, x]);
    const mx = Math.min(...shape.map(c => c[0])), my = Math.min(...shape.map(c => c[1]));
    shape = shape.map(([x, y]) => [x - mx, y - my]).slice(0, plan.targets.length);
    // Pair cells left-to-right / bottom-up with targets the same way, so
    // fragments don't cross over each other much.
    const cellsSorted = shape.slice().sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const tSorted = plan.targets.slice().sort((a, b) => a[0] - b[0] || b[1] - a[1]);
    const w = Math.max(...shape.map(c => c[0])) + 1;
    const x = Math.max(0, Math.min(cols - w, plan.c0 + (((4 - w) / 2) | 0)));
    pieces.push({ x, y: -4 - Math.random() * 3, vy: rnd(2, 6),
                  cells: cellsSorted.map(([dx, dy], i) => ({ dx, dy, tx: tSorted[i][0], ty: tSorted[i][1],
                                                            color: colorAt(tSorted[i][0], tSorted[i][1]) })) });
    return true;
  }

  // Contact surfaces: the floor, settled dots, and fragments already resting
  // at their cell (waiting for the one below to land).
  let resting = new Set();
  const solid = (x, y) => y >= rows || (y >= 0 && x >= 0 && x < cols && (grid[y][x] || resting.has(y * cols + x)));
  function shatter(p) {
    const cx = p.x + 1.5;
    for (const c of p.cells) {
      const x = p.x + c.dx, y = p.y + c.dy;
      bits.push({ x, y, vx: (x - cx) * rnd(1.5, 3) + rnd(-2, 2), vy: -p.vy * rnd(0.12, 0.3),
                  rot: 0, vr: rnd(-9, 9), age: 0, tx: c.tx, ty: c.ty, color: c.color });
    }
    p.dead = true;
  }
  const overlaps = (a, b) => Math.abs(a.x - b.x) <= 4 && Math.abs(a.y - b.y) < 4 && a.cells.some(ca => b.cells.some(cb =>
    a.x + ca.dx === b.x + cb.dx && Math.abs((a.y + ca.dy) - (b.y + cb.dy)) < 1));

  function step(dt) {
    const target = finishing ? 1 : Math.max(0, Math.min(0.985, progress()));
    if (!primed && mural) {     // arriving mid-run: the finished rows are already there
      primed = true;
      const n = Math.floor(target * cap() * 0.95);
      for (let i = 0; i < n; i++) {
        const low = Math.min(...planned);
        const cands = []; for (let c = 0; c < cols; c++) if (planned[c] <= low + 1) cands.push(c);
        const t = reserve(pick(cands)); if (!t) break;
        settle(t[0], t[1], colorAt(t[0], t[1]));
      }
    }
    if (!mural && !finishing) return;          // wait for the portrait
    spawnIn -= dt;
    const want = target * cap() - reserved;
    if (want > 0 && spawnIn <= 0) {
      if (spawn()) spawnIn = finishing ? 0.01 : Math.max(0.05, 0.6 - want / cap() * 4);
    }
    if (finishing && reserved < cap()) {          // the last rows pour in
      for (let i = 0; i < 3 && pieces.length < 70; i++) spawn();
    }
    resting = new Set();
    for (const b of bits) if (b.age > 0.2 && Math.hypot(b.tx - b.x, b.ty - b.y) < 0.35) resting.add(b.ty * cols + b.tx);
    for (const p of pieces) {
      p.vy = Math.min(p.vy + G * dt, 40);
      const ny = p.y + p.vy * dt;
      let hit = false;
      for (let y = Math.floor(p.y); y <= Math.floor(ny) && !hit; y++) {
        if (p.cells.some(c => solid(p.x + c.dx, y + c.dy + 1))) { p.y = y; hit = true; }   // touching: stop there
      }
      if (hit) { shatter(p); continue; }
      p.y = ny;
      for (const q of pieces) if (q !== p && !q.dead && overlaps(p, q)) { shatter(p); shatter(q); break; }
    }
    pieces = pieces.filter(p => !p.dead);
    for (const b of bits) {
      b.age += dt;
      if (b.age < 0.2) {                    // scatter from the impact
        b.vy += G * dt;
      } else {                              // then home in on the reserved cell
        b.vx += (K * (b.tx - b.x) - DAMP * b.vx) * dt;
        b.vy += (K * (b.ty - b.y) - DAMP * b.vy) * dt;
        b.vr *= Math.exp(-5 * dt); b.rot *= Math.exp(-5 * dt);
      }
      b.x += b.vx * dt; b.y += b.vy * dt; b.rot += b.vr * dt;
      const d = Math.hypot(b.tx - b.x, b.ty - b.y), v = Math.hypot(b.vx, b.vy);
      if (b.age > 0.2 && d < 0.08 && v < 2 && supported(b.tx, b.ty)) { settle(b.tx, b.ty, b.color); b.dead = true; }
      else if (b.age > 6) { settle(b.tx, b.ty, b.color); b.dead = true; }   // never strand a block
    }
    bits = bits.filter(b => !b.dead);
    if (finishing && !finishing.done) {
      const t = performance.now() - finishing.at;
      if (t > 9000) {                       // safety net: complete what's left
        for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (!grid[y][x]) settle(x, y, colorAt(x, y));
        pieces = []; bits = [];
      }
      if (settled >= cap()) { finishing.done = true; setTimeout(finishing.cb, 500); }
    }
  }

  function square(x, y, color, rot) {
    ctx.fillStyle = color;
    if (rot) { ctx.save(); ctx.translate(x + cell / 2, y + cell / 2); ctx.rotate(rot); ctx.fillRect(-cell / 2 + 0.5, -cell / 2 + 0.5, cell - 1, cell - 1); ctx.restore(); }
    else ctx.fillRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
  }
  function dot(x, y, color, r) {
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(x * cell + cell / 2, y * cell + cell / 2, cell * r, 0, 6.2832); ctx.fill();
  }
  function draw() {
    ctx.clearRect(0, 0, W, H);
    ctx.save(); ctx.translate((W - cols * cell) / 2, H - rows * cell);
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) { const g = grid[y][x]; if (g) dot(x, y, g.color, g.r); }
    for (const p of pieces) for (const c of p.cells) square((p.x + c.dx) * cell, (p.y + c.dy) * cell, c.color, 0);
    for (const b of bits) {
      const d = Math.hypot(b.tx - b.x, b.ty - b.y);
      if (d < 0.6 && b.age > 0.2) dot(b.x, b.y, b.color, 0.5);   // rounding off as it arrives
      else square(b.x * cell, b.y * cell, b.color, b.rot);
    }
    ctx.restore();
  }
  function frame(t) {
    if (!canvas.isConnected) return;
    if (canvas.clientWidth !== W || canvas.clientHeight !== H) resize();
    const dt = Math.min(0.04, (t - (last || t)) / 1000); last = t;
    if (cols && rows) {
      if (api_.onLevel) api_.onLevel(settled / cap());
      if (reduce) {        // no motion: the mural at the current level, bottom-up
        const n = Math.floor((finishing ? 1 : progress()) * cap()) - settled;
        for (let i = 0; i < n; i++) { const low = Math.min(...planned); const c = planned.indexOf(low); const r = reserve(c); if (!r) break; settle(r[0], r[1], colorAt(r[0], r[1])); }
        if (finishing && !finishing.done) { finishing.done = true; setTimeout(finishing.cb, 300); }
      } else step(dt);
      draw();
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
  return Object.assign(api_, {
    setMural(url) {
      const img = new Image();
      img.onload = () => { muralImg = img; buildMural(); };
      img.src = url;
    },
    finish(cb) {
      if (finishing) return;
      if (!canvas.isConnected || !cols) { cb(); return; }
      finishing = { cb, at: performance.now(), done: false };
    },
  });
}
