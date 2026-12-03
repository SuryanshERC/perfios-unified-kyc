/* The customer's floating assistance pill (Co-browse Assistant design: the side panel and the
   floating avatar). One place for everything the agent asks of the customer: the incoming call,
   the call controls and video, "Allow video", and the real-page mirror consent.

   - Floating: drag it by its header (or the minimized chip) anywhere on the screen; the spot is
     remembered for this tab.
   - Minimizable: "–" folds it to a small chip (a dot and a one-line caption); tap to open again.
     It opens by itself when something needs the customer (a ring, a consent question).
   - Never part of what the assistant sees (data-cobrowse-ignore).

   Other scripts get a section: const el = AssistPill.section('call'); then set el.innerHTML and
   el.hidden. The pill shows while any section has content, and AssistPill.attention('call') opens
   it. */
(() => {
  'use strict';
  const css = `
    .ap{position:fixed;z-index:2147483001;right:16px;top:84px;width:320px;max-width:calc(100vw - 16px);
      --assist:#e11d6a;--assist-soft:#fde3ee;--on-assist:#fff;--surface:#fff;--surface2:#f5f7fa;--line:#dce1e9;
      --fg:#121722;--muted:#586174;--brand:#0f766e;--bad:#b91c1c;
      --shadow:0 1px 2px rgba(18,23,34,.06),0 8px 28px rgba(18,23,34,.14);
      font:14px/1.45 "Plus Jakarta Sans",system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif;color:var(--fg)}
    @media (prefers-color-scheme:dark){.ap{--assist:#ff5c97;--assist-soft:#3a1626;--on-assist:#2b0714;--surface:#151a24;
      --surface2:#1b2230;--line:#2a3245;--fg:#e8ecf4;--muted:#98a2b6;--brand:#2dd4bf;--bad:#f87171;
      --shadow:0 1px 2px rgba(0,0,0,.4),0 8px 28px rgba(0,0,0,.35)}}
    .ap[hidden],.ap [hidden]{display:none!important}
    .ap-panel{background:var(--surface);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);overflow:hidden}
    .ap-head{display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid var(--line);cursor:grab;user-select:none;touch-action:none}
    .ap-head:active{cursor:grabbing}
    .ap-orb{width:30px;height:30px;border-radius:50%;background:var(--assist);display:grid;place-items:center;flex:none}
    .ap-orb svg{width:16px;height:16px}
    .ap-grow{flex:1;min-width:0}.ap-grow b{display:block;font-size:13.5px}.ap-grow small{display:block;color:var(--muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ap-min{all:unset;cursor:pointer;width:28px;height:28px;border-radius:8px;display:grid;place-items:center;color:var(--muted);font-size:18px;font-weight:700}
    .ap-min:hover{background:var(--surface2);color:var(--fg)}
    .ap-min:focus-visible,.ap-chip:focus-visible{outline:2px solid var(--assist);outline-offset:2px}
    .ap-body>section{padding:12px}
    .ap-body>section+section{border-top:1px solid var(--line)}
    /* minimized: one small chip, a dot and the caption; no circle, no second card */
    .ap.is-min{width:auto}
    .ap-mini{display:flex;justify-content:flex-end}
    .ap-chip{all:unset;box-sizing:border-box;cursor:grab;display:inline-flex;align-items:center;gap:8px;height:32px;max-width:240px;
      padding:0 12px 0 10px;border-radius:999px;background:var(--surface);border:1px solid var(--line);box-shadow:var(--shadow);
      font-size:12.5px;font-weight:600;color:var(--fg);touch-action:none;user-select:none}
    .ap-chip:hover{border-color:var(--assist)}
    .ap-chip:active{cursor:grabbing}
    .ap-dot{width:8px;height:8px;border-radius:50%;background:var(--assist);flex:none}
    .ap-cap{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    .ap.live .ap-dot{animation:ap-pl 1.4s ease-in-out infinite}
    @keyframes ap-pl{0%,100%{box-shadow:0 0 0 0 rgba(225,29,106,.5)}50%{box-shadow:0 0 0 5px rgba(225,29,106,0)}}
    @media (prefers-reduced-motion:reduce){.ap.live .ap-dot{animation:none}}
    /* shared bits for sections */
    .ap .row{display:flex;gap:8px;margin-top:10px}
    .ap .row button{all:unset;cursor:pointer;flex:1;text-align:center;padding:8px 10px;border-radius:9px;font-weight:700;font-size:12.5px;
      background:var(--surface2);border:1px solid var(--line);color:var(--fg)}
    .ap .row button.go{background:var(--assist);border-color:var(--assist);color:var(--on-assist)}
    .ap .row button.end{background:var(--bad);border-color:var(--bad);color:#fff}
    .ap .row button:focus-visible{outline:2px solid var(--assist);outline-offset:2px}
    .ap .t{font-weight:700;font-size:14px}.ap .s{color:var(--muted);font-size:12.5px;margin-top:2px}
    .ap .ask{margin-top:10px;border:1px solid var(--assist);border-radius:12px;padding:10px 12px}
    @media (max-width:480px){.ap{width:auto;left:8px;right:8px}.ap.is-min{left:auto}}`;
  const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);

  const WAVE = '<svg viewBox="0 0 24 24" fill="none" stroke="var(--on-assist)" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 10v4M9 7v10M13 4v16M17 8v8M21 11v2"/></svg>';
  const root = document.createElement('div');
  root.className = 'ap'; root.hidden = true;
  root.setAttribute('data-cobrowse-ignore', '');
  root.setAttribute('role', 'region'); root.setAttribute('aria-label', 'Guided assistance');
  root.innerHTML = `<div class="ap-panel"><div class="ap-head" data-drag><span class="ap-orb">${WAVE}</span>
      <div class="ap-grow"><b>Guided assistance</b><small data-sub>Your agent can help you here</small></div>
      <button class="ap-min" type="button" aria-label="Minimize" title="Minimize">–</button></div>
      <div class="ap-body"></div></div>
    <div class="ap-mini" hidden><button class="ap-chip" type="button" data-drag aria-label="Open guided assistance">
      <span class="ap-dot" aria-hidden="true"></span><span class="ap-cap" aria-live="polite"></span></button></div>`;
  document.body.appendChild(root);
  const panel = root.querySelector('.ap-panel'), body = root.querySelector('.ap-body');
  const mini = root.querySelector('.ap-mini'), cap = root.querySelector('.ap-cap'), sub = root.querySelector('[data-sub]');
  const sections = new Map();
  let minimized = false;

  /* ---------- position: dragged, remembered for this tab, always kept on screen ---------- */
  const KEY = 'assist-pill:pos';
  function place(x, y) {
    const r = root.getBoundingClientRect();
    const nx = Math.max(8, Math.min(innerWidth - r.width - 8, x)), ny = Math.max(8, Math.min(innerHeight - r.height - 8, y));
    Object.assign(root.style, { left: `${nx}px`, top: `${ny}px`, right: 'auto', bottom: 'auto' });
    try { sessionStorage.setItem(KEY, JSON.stringify({ x: nx, y: ny })); } catch { /* private mode */ }
  }
  function restore() {
    try { const p = JSON.parse(sessionStorage.getItem(KEY) || 'null'); if (p) place(p.x, p.y); } catch { /* none */ }
  }
  let drag = null;
  root.addEventListener('pointerdown', (ev) => {
    const handle = ev.target.closest('[data-drag]');
    if (!handle || ev.target.closest('.ap-min')) return;
    const r = root.getBoundingClientRect();
    drag = { dx: ev.clientX - r.left, dy: ev.clientY - r.top, x0: ev.clientX, y0: ev.clientY, moved: false, handle };
    handle.setPointerCapture?.(ev.pointerId);
  });
  root.addEventListener('pointermove', (ev) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.x0, ev.clientY - drag.y0) < 4) return;
    drag.moved = true;
    place(ev.clientX - drag.dx, ev.clientY - drag.dy);
  });
  root.addEventListener('pointerup', () => {
    const d = drag; drag = null;
    if (d && !d.moved && d.handle.classList.contains('ap-chip')) setMin(false);     // a tap, not a drag
  });
  addEventListener('resize', () => { const r = root.getBoundingClientRect(); if (root.style.left) place(r.left, r.top); });

  /* ---------- minimize / expand ---------- */
  function setMin(on) {
    const before = root.getBoundingClientRect();
    minimized = on;
    panel.hidden = on; mini.hidden = !on;
    root.classList.toggle('is-min', on);
    refresh();
    // Keep the right edge where it was, so the chip folds into the pill's corner (and back).
    if (root.style.left) { const after = root.getBoundingClientRect(); place(before.right - after.width, before.top); }
  }
  root.querySelector('.ap-min').addEventListener('click', () => setMin(true));

  function caption() {
    for (const el of sections.values()) {
      if (el.hidden || !el.innerHTML.trim()) continue;
      const line = (el.innerText || '').split('\n').map((s) => s.trim()).find(Boolean);
      if (line) return line;
    }
    return 'Guided assistance';
  }
  function refresh() {
    const any = [...sections.values()].some((el) => !el.hidden && el.innerHTML.trim());
    root.hidden = !any;
    const text = caption();
    cap.textContent = text; sub.textContent = text;
    root.classList.toggle('live', any && /call|see this page/i.test(text));
  }
  new MutationObserver(refresh).observe(body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden'] });

  window.AssistPill = {
    /** A section of the pill for one feature ('call', 'mirror'). Order of first request = order shown. */
    section(name) {
      if (!sections.has(name)) {
        const el = document.createElement('section');
        el.hidden = true; el.dataset.part = name;
        body.appendChild(el); sections.set(name, el);
      }
      return sections.get(name);
    },
    /** Something needs the customer (a ring, a consent question): open the pill. */
    attention() { if (minimized) setMin(false); },
  };
  restore();
})();
