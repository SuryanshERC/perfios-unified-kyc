/* Live Assist real-page mirror, the customer's side.

   With the customer's permission, the human agent sees THIS page as it is (layout, text, scroll),
   not a wireframe. Compliance (Saraswat Bank POC note s1, s3, s5):
   - asks first, on screen, and nothing is sent before Allow; Stop sharing is always on screen;
   - only this page's own content is sent, never the screen or other tabs;
   - MASKED HERE, in the browser, before anything leaves it:
       every typed value, password / OTP / card fields included (the agent only ever sees a
       fixed •••••• for a field that has something in it: never the value, never its length),
       PAN, Aadhaar, card, IFSC, account-number and OTP patterns in any text on the page,
       and anything the bank marks data-cobrowse-private (left out entirely);
   - it goes to the CognifAI backend (deployable in India), which keeps it in memory only.

   assist.js calls AssistMirror.onAgent(present, {code, agent}) from the SDK's onAgent. The backend
   address comes from ?call_api= on the agent's link; without it this file does nothing. The
   recorder (rrweb, MIT) is a local vendor file loaded only after Allow. */
(() => {
  'use strict';
  const api = (() => {
    try { const u = new URL(new URLSearchParams(location.search).get('call_api') || ''); return /^https?:$/.test(u.protocol) ? u.origin : ''; }
    catch { return ''; }
  })();
  if (!api) return;

  /* ---------- masking: the same patterns as the SDK's own redactor ---------- */
  const PATTERNS = [
    /\b[A-Z]{5}[0-9]{4}[A-Z]\b/g,                         // PAN
    /\b(?:\d[ -]?){13,19}\b/g,                            // card numbers (before Aadhaar: a card holds 12 digits)
    /\b\d{4}\s?\d{4}\s?\d{4}\b/g,                         // Aadhaar
    /\b[A-Z]{4}0[A-Z0-9]{6}\b/g,                          // IFSC
    /\b\d{9,18}\b/g,                                      // account numbers: long digit runs
  ];
  const OTP_CONTEXT = /otp|one[- ]?time|passcode|\bpin\b|verification code/i;
  function redact(text) {
    let out = String(text || '');
    for (const re of PATTERNS) out = out.replace(re, (m) => m.replace(/[A-Za-z0-9]/g, '•'));
    if (OTP_CONTEXT.test(out)) out = out.replace(/\b\d{4,8}\b/g, (m) => '•'.repeat(m.length));
    return out;
  }
  // Left out of the recording entirely. Password, OTP and card fields are NOT here any more: a
  // left-out field loses its attributes in the agent's copy, so the page there looked different
  // (a field's label jumped up). They are recorded like any input, and maskInput() below sends
  // their value as a fixed mask, so nothing typed, nor its length, ever leaves this browser.
  const BLOCK = ['[data-cobrowse-ignore]', '[data-cobrowse-private]', '#cn-cobrowse-root'].join(', ');
  const maskInput = (text) => (text ? '••••••' : '');

  /* ---------- this site's own fonts, for the agent's copy ----------
     The agent's console replays this page from another address, and browsers refuse to load a
     site's font files there unless the site allows it (most never do), so the copy fell back to
     Arial and looked washed out. Here, on the page itself, the files load like any of the site's
     own files: read them once, same-origin only, and send them as data with each full page. */
  const FONT_MAX = 400 * 1024, FONTS_MAX = 1500 * 1024;
  const FONT_TYPE = /^(font\/[\w.+-]+|application\/(?:font-[\w.+-]+|x-font-[\w.+-]+|octet-stream))$/;
  let fontsEvent = null, fontsReady = null;
  function base64(buf) {
    const bytes = new Uint8Array(buf); let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function collectFonts() {
    if (fontsReady) return fontsReady;
    fontsReady = (async () => {
      const faces = []; let total = 0;
      for (const sheet of [...document.styleSheets]) {
        let rules; try { rules = sheet.cssRules; } catch { continue; }      // another site's stylesheet
        for (const rule of rules || []) {
          if (rule.type !== 5) continue;                                     // CSSRule.FONT_FACE_RULE
          const st = rule.style;
          const m = /url\(\s*['"]?([^'")]+)['"]?\s*\)/.exec(st.getPropertyValue('src') || '');
          if (!m) continue;
          let u; try { u = new URL(m[1], sheet.href || location.href); } catch { continue; }
          if (u.origin !== location.origin) continue;                        // only this site's own files
          try {
            const res = await fetch(u.href, { credentials: 'same-origin' });
            if (!res.ok) continue;
            const buf = await res.arrayBuffer();
            if (buf.byteLength > FONT_MAX || total + buf.byteLength > FONTS_MAX) continue;
            total += buf.byteLength;
            const ct = (res.headers.get('content-type') || '').split(';')[0].trim();
            const ext = (u.pathname.split('.').pop() || '').toLowerCase();
            const type = FONT_TYPE.test(ct) ? ct : ({ woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf' }[ext] || 'font/woff2');
            faces.push({
              family: st.getPropertyValue('font-family'), weight: st.getPropertyValue('font-weight'),
              style: st.getPropertyValue('font-style'), stretch: st.getPropertyValue('font-stretch'),
              unicodeRange: st.getPropertyValue('unicode-range'), src: `data:${type};base64,${base64(buf)}`,
            });
          } catch { /* that file could not be read: the agent's copy uses a fallback for it */ }
        }
      }
      fontsEvent = faces.length ? { tag: 'cn-fonts', payload: { faces } } : null;
    })();
    return fontsReady;
  }
  // rrweb's own "custom" event (type 5): the console reads it, the backend relays it like any event.
  const fontsFor = (ts) => ({ type: 5, timestamp: ts, data: fontsEvent });

  /* ---------- the customer's controls ---------- */
  // Lives in the floating pill (pill.js): draggable, minimizable, the design's colours.
  const box = window.AssistPill.section('mirror');
  const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let ctx = { code: '', agent: null };
  let present = false, asking = false, declined = false;
  let ws = null, stopRec = null, queue = [], flushTimer = 0, poll = 0, recReady = null;

  function paintAsk(who) {
    box.hidden = false;
    box.innerHTML = `<div class="t">${esc(who)} would like to see this page to help you</div>
      <div class="s">They will see this page as you see it. Anything you type, and Aadhaar, PAN, OTP, card and account numbers, stay hidden from them. Only this page is shared. You can stop at any time.</div>
      <div class="row"><button data-a="no">Not now</button><button class="go" data-a="yes">Allow</button></div>`;
    window.AssistPill.attention();
  }
  function paintSharing(who) {
    box.hidden = false;
    box.innerHTML = `<div class="t"><span class="wc__dot"></span>${esc(who)} can see this page</div>
      <div class="s">Typed details, Aadhaar, PAN, OTP, card and account numbers stay hidden.</div>
      <div class="row"><button data-a="stop">Stop sharing</button></div>`;
  }
  const hide = () => { box.hidden = true; box.innerHTML = ''; };
  const who = () => (ctx.agent?.name ? `${ctx.agent.name}${ctx.agent.org ? ` from ${ctx.agent.org}` : ''}` : 'Your agent');

  box.addEventListener('click', (ev) => {
    const a = ev.target?.closest?.('[data-a]')?.getAttribute('data-a');
    if (a === 'yes') { asking = false; void share(); }
    else if (a === 'no') { asking = false; declined = true; hide(); }
    else if (a === 'stop') { stop(); declined = true; }
  });

  /* ---------- waiting for the agent to open the real-page view ---------- */
  function watchForWanted() {
    clearInterval(poll);
    if (!present || !ctx.code) return;
    const check = async () => {
      if (!present || ws || asking || declined) return;
      try {
        const r = await fetch(`${api}/api/cobrowse-assist/mirror/${encodeURIComponent(ctx.code)}/wanted`);
        const j = r.ok ? await r.json() : null;
        if (j?.wanted && !ws && !asking && !declined) {
          if (j.agent && !ctx.agent?.name) ctx.agent = { ...(ctx.agent || {}), name: j.agent };
          asking = true; paintAsk(who());
        }
      } catch { /* backend unreachable: try again */ }
    };
    void check();
    poll = setInterval(check, 3000);
  }

  function loadRecorder() {
    if (window.rrwebRecord) return Promise.resolve();
    if (recReady) return recReady;
    recReady = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = './vendor/rrweb-record.umd.min.js';
      s.onload = () => (window.rrwebRecord ? resolve() : reject(new Error('recorder_missing')));
      s.onerror = () => reject(new Error('recorder_load_failed'));
      document.head.appendChild(s);
    });
    return recReady;
  }

  /* rrweb blocks a matching element only when it first records it: the element goes out as an
     empty placeholder (rr_width / rr_height). Anything added LATER inside that element's shadow
     root (the SDK draws its rings, bubbles and pointer there) is still recorded, and the agent
     saw the customer's ring next to the console's own. So: remember every placeholder's id and
     drop whatever is added inside it, and any later change to those nodes. */
  const blocked = new Set();
  function markBlocked(node, inside) {
    if (!node || typeof node.id !== 'number') return;
    const isBlocked = inside || !!(node.attributes && 'rr_width' in node.attributes);
    if (isBlocked) blocked.add(node.id);
    for (const c of node.childNodes || []) markBlocked(c, isBlocked);
  }
  function scrub(e) {
    if (e.type === 2) { blocked.clear(); markBlocked(e.data?.node, false); return e; }
    const d = e.type === 3 && e.data;
    if (!d || d.source !== 0) return e;                     // only DOM mutations carry nodes
    const adds = [];
    for (const a of d.adds || []) {
      if (blocked.has(a.parentId)) { markBlocked(a.node, true); continue; }
      markBlocked(a.node, false);
      adds.push(a);
    }
    const keep = (x) => !blocked.has(x.id);
    const out = { ...d, adds, texts: (d.texts || []).filter(keep), attributes: (d.attributes || []).filter(keep),
      removes: (d.removes || []).filter(keep) };
    if (!out.adds.length && !out.texts.length && !out.attributes.length && !out.removes.length) return null;
    return { ...e, data: out };
  }

  function flush() {
    flushTimer = 0;
    if (!ws || ws.readyState !== 1 || !queue.length) return;
    const events = queue; queue = [];
    try { ws.send(JSON.stringify({ events })); } catch { /* closing */ }
  }

  async function share() {
    try { await loadRecorder(); } catch { hide(); return; }
    const url = `${api.replace(/^http/, 'ws')}/api/cobrowse-assist/mirror/${encodeURIComponent(ctx.code)}/publish`;
    const sock = new WebSocket(url);
    ws = sock;
    sock.onopen = () => {
      paintSharing(who());
      stopRec = window.rrwebRecord.record({
        emit(raw) {
          const e = scrub(raw);
          if (!e) return;
          queue.push(e);
          if (e.type === 2) {                                // a full page: send at once, its fonts with it
            if (fontsEvent) queue.push(fontsFor(e.timestamp + 1));
            flush();
          } else if (!flushTimer) flushTimer = setTimeout(flush, 250);
        },
        maskAllInputs: true, maskInputFn: maskInput,       // every typed value -> a fixed ••••••
        maskTextSelector: '*', maskTextFn: redact,         // PAN / Aadhaar / card / IFSC / account / OTP in text
        blockSelector: BLOCK,                              // bank-private areas and our own UI
        recordCanvas: false, collectFonts: false, inlineImages: false, recordCrossOriginIframes: false,
        sampling: { mousemove: 80, scroll: 120, input: 'last' },
      });
      // The first full page went out before the fonts were read: send them as soon as they are.
      void collectFonts().then(() => {
        if (fontsEvent && ws === sock && sock.readyState === 1) { queue.push(fontsFor(Date.now())); flush(); }
      });
    };
    sock.onmessage = (m) => {
      let msg = null; try { msg = JSON.parse(m.data); } catch { return; }
      if (msg?.t === 'resnapshot') { try { window.rrwebRecord.record.takeFullSnapshot(true); } catch { /* not recording */ } }
      else if (msg?.t === 'stop') stop();
    };
    sock.onclose = () => { if (ws === sock) stop(); };
  }

  function stop() {
    try { stopRec?.(); } catch { /* already stopped */ }
    stopRec = null; queue = []; clearTimeout(flushTimer); flushTimer = 0;
    const s = ws; ws = null;
    try { s?.close(); } catch { /* gone */ }
    hide();
  }

  window.AssistMirror = {
    /** From the SDK's onAgent: an agent joined (wait for them to open the view) or left (stop). */
    onAgent(isPresent, next) {
      if (next?.code) ctx.code = next.code;
      if (next?.agent) ctx.agent = next.agent;
      present = !!isPresent;
      if (present) { declined = false; watchForWanted(); }
      else { clearInterval(poll); asking = false; stop(); }
    },
    stop,
  };
})();
