/* Live Assist browser call, the customer's side.

   A human agent in CognifAI can talk to the customer right here in the browser instead of
   phoning them, and switch that call between audio and video. Nothing happens until the agent
   joins the session (Join / Take over in Live Assist); then this page rings, and only if the
   customer taps Answer does it ask for the microphone and join. Video needs a second yes: the
   agent asks, the customer taps Allow, and only then is the camera opened.

   assist.js calls AssistWebCall.onMode(mode, {code, agent}) from the SDK's onControl, and
   AssistWebCall.hangup() when assistance stops. The call itself is a LiveKit room the CognifAI
   backend hands out per session (src/cobrowse/assist_call.py); livekit-client is a local vendor
   file loaded only when the customer answers. The backend address comes from ?call_api= on the
   agent's link; without it this file does nothing.

   The customer can also call the agent ("Call agent" in the pill, once a human agent's session
   is live here): that rings every agent's console in CognifAI, on any page; when one answers,
   this page joins with no second tap. See callAgent() below.

   Data messages with the agent, topic "assist-call":
     agent -> page: video-request, video-off, end      page -> agent: video-accept, video-decline, video-off */
(() => {
  'use strict';
  const TOPIC = 'assist-call';
  const api = (() => {
    try {
      const raw = new URLSearchParams(location.search).get('call_api') || '';
      const u = new URL(raw);
      return /^https?:$/.test(u.protocol) ? u.origin : '';
    } catch { return ''; }
  })();

  let room = null;
  let state = 'idle';            // idle | calling | ringing | joining | live
  let ctx = { code: '', agent: null };
  // The customer can call the agent: only once a human agent's session is live on this page.
  let canCall = false;
  let notice = null;             // { t, s }: how the last call request ended, shown with "Call again"
  let pollTimer = 0, giveUpTimer = 0;
  let videoOn = false;
  let muted = false;
  let lkReady = null;

  // Lives in the floating pill (pill.js): draggable, minimizable, the design's colours.
  const css = `
    .ap .wc__vid{position:relative;background:#000;aspect-ratio:4/3;margin:-12px -12px 10px}
    .ap .wc__vid video{width:100%;height:100%;object-fit:cover;display:block}
    .ap .wc__self{position:absolute;right:8px;bottom:8px;width:34%!important;height:auto!important;border-radius:8px;border:1px solid rgba(255,255,255,.4);transform:scaleX(-1)}
    .ap .wc__self.is-full{position:static;width:100%!important;height:100%!important;border:0;border-radius:0}
    .ap .wc__label{position:absolute;left:10px;top:10px;max-width:calc(100% - 20px);font-size:12px;color:#fff;background:rgba(0,0,0,.5);padding:3px 9px;border-radius:999px}
    .ap .wc__dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--brand);margin-right:6px;vertical-align:middle}`;
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  const box = window.AssistPill.section('call');

  const esc = s => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const who = () => {
    const a = ctx.agent || {};
    return `${esc(a.name || 'Your agent')}${a.org ? ` from ${esc(a.org)}` : ''}`;
  };

  let pendingVideoAsk = false;
  let remoteVideoEl = null;
  let selfVideoEl = null;
  let remoteVideo = false;       // the agent's camera is on and reaching us

  // Is any remote camera live (published, subscribed, not muted)?
  function hasRemoteVideo() {
    const L = window.LivekitClient;
    if (!room || !L) return false;
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(L.Track.Source.Camera);
      if (pub?.track && !pub.isMuted) return true;
    }
    return false;
  }
  function refreshRemote() { const v = hasRemoteVideo(); if (v !== remoteVideo) { remoteVideo = v; paint(); } }

  function paint() {
    if (state === 'idle') {
      remoteVideoEl = selfVideoEl = null;
      if (!canCall || !api || !ctx.code) { box.hidden = true; box.innerHTML = ''; return; }
      box.hidden = false;
      box.innerHTML = notice
        ? `<div><div class="t">${esc(notice.t)}</div><div class="s">${esc(notice.s)}</div>
            <div class="row"><button data-a="dismiss">OK</button><button class="go" data-a="call">Call again</button></div></div>`
        : `<div><div class="t">Talk to your agent</div>
            <div class="s">Call here in your browser. No phone needed.</div>
            <div class="row"><button class="go" data-a="call">Call agent</button></div></div>`;
      return;
    }
    box.hidden = false;
    if (state === 'calling') {
      box.innerHTML = `<div><div class="t">Calling your agent…</div>
        <div class="s">Please stay on this page. Your microphone is used only once an agent answers.</div>
        <div class="row"><button data-a="cancel">Cancel</button></div></div>`;
      return;
    }
    if (state === 'ringing') {
      window.AssistPill.attention();
      box.innerHTML = `<div><div class="t">${who()} is calling you</div>
        <div class="s">Talk here in your browser. No phone needed. Your microphone is used only after you answer.</div>
        <div class="row"><button data-a="decline">Not now</button><button class="go" data-a="answer">Answer</button></div></div>`;
      return;
    }
    if (state === 'joining') {
      box.innerHTML = `<div><div class="t">Connecting…</div><div class="s">Allow the microphone if your browser asks.</div></div>`;
      return;
    }
    // live
    const video = videoOn ? `<div class="wc__vid"><video autoplay playsinline data-r="remote"${remoteVideo ? '' : ' hidden'}></video>
      <video class="wc__self${remoteVideo ? '' : ' is-full'}" autoplay playsinline muted data-r="self"></video>
      ${remoteVideo ? '' : `<span class="wc__label">You · waiting for ${who()}'s camera</span>`}</div>` : '';
    const ask = pendingVideoAsk ? `<div class="ask">${who()} would like to switch to video. Your camera will turn on.
        <div class="row"><button data-a="video-no">Not now</button><button class="go" data-a="video-yes">Allow video</button></div></div>` : '';
    box.innerHTML = `${video}<div><div class="t"><span class="wc__dot"></span>On a call with ${who()}</div>
      <div class="s">${videoOn ? 'Video call' : 'Audio call'}. You can end it at any time.</div>${ask}
      <div class="row"><button data-a="mute">${muted ? 'Unmute' : 'Mute'}</button>
      ${videoOn ? '<button data-a="camera-off">Camera off</button>' : ''}
      <button class="end" data-a="end">End call</button></div></div>`;
    remoteVideoEl = box.querySelector('[data-r="remote"]');
    selfVideoEl = box.querySelector('[data-r="self"]');
    attachVideos();
  }

  function attachVideos() {
    if (!room || !videoOn) return;
    const L = window.LivekitClient;
    for (const p of room.remoteParticipants.values()) {
      const pub = p.getTrackPublication(L.Track.Source.Camera);
      if (pub?.track && remoteVideoEl) pub.track.attach(remoteVideoEl);
    }
    const mine = room.localParticipant.getTrackPublication(L.Track.Source.Camera)?.track;
    if (mine && selfVideoEl) mine.attach(selfVideoEl);
  }

  function loadLiveKit() {
    if (window.LivekitClient) return Promise.resolve();
    if (lkReady) return lkReady;
    lkReady = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = './vendor/livekit-client.umd.js';
      s.onload = () => (window.LivekitClient ? resolve() : reject(new Error('livekit_missing')));
      s.onerror = () => reject(new Error('livekit_load_failed'));
      document.head.appendChild(s);
    });
    return lkReady;
  }

  function send(t) {
    if (!room) return;
    try { room.localParticipant.publishData(new TextEncoder().encode(JSON.stringify({ t })), { reliable: true, topic: TOPIC }); } catch {}
  }

  async function answer() {
    state = 'joining'; paint();
    try {
      await loadLiveKit();
      const r = await fetch(`${api}/api/cobrowse-assist/call/${encodeURIComponent(ctx.code)}/customer`);
      if (!r.ok) throw new Error(r.status === 404 ? 'The agent is no longer calling.' : 'The call service is unavailable.');
      const join = await r.json();
      if (join.agent) ctx.agent = { ...(ctx.agent || {}), ...join.agent };
      const L = window.LivekitClient;
      const rm = new L.Room({ adaptiveStream: true, dynacast: true });
      room = rm;
      rm.on(L.RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === L.Track.Kind.Audio) { const el = track.attach(); el.hidden = true; box.appendChild(el); }
        else if (track.kind === L.Track.Kind.Video) { if (remoteVideoEl) track.attach(remoteVideoEl); refreshRemote(); }
      });
      rm.on(L.RoomEvent.TrackUnsubscribed, (track) => { track.detach().forEach(el => { if (el.tagName === 'AUDIO') el.remove(); }); refreshRemote(); });
      rm.on(L.RoomEvent.TrackMuted, refreshRemote);
      rm.on(L.RoomEvent.TrackUnmuted, refreshRemote);
      rm.on(L.RoomEvent.DataReceived, (payload, _p, _k, topic) => {
        if (topic && topic !== TOPIC) return;
        let m = null;
        try { m = JSON.parse(new TextDecoder().decode(payload)); } catch { return; }
        if (m?.t === 'video-request') { pendingVideoAsk = true; paint(); window.AssistPill.attention(); }
        else if (m?.t === 'video-off') { void camera(false); }
        else if (m?.t === 'end') { leave(); }
      });
      rm.on(L.RoomEvent.Disconnected, () => { if (room === rm) leave(); });
      await rm.connect(join.url, join.token);
      await rm.localParticipant.setMicrophoneEnabled(true);
      state = 'live'; paint();
    } catch (e) {
      leave();
      box.hidden = false;
      box.innerHTML = `<div><div class="t">The call could not start</div><div class="s">${esc(e?.message || 'Please try again.')}</div>
        <div class="row"><button data-a="close">Close</button></div></div>`;
    }
  }

  async function camera(on) {
    if (!room) return;
    try { await room.localParticipant.setCameraEnabled(on); } catch { on = false; }
    videoOn = on;
    pendingVideoAsk = false;
    paint();
  }

  function leave() {
    stopPolling();
    const rm = room;
    room = null;
    try { rm?.disconnect(); } catch {}
    state = 'idle'; videoOn = false; muted = false; pendingVideoAsk = false; remoteVideo = false;
    paint();
  }

  /* ---------- the customer calls the agent ----------
     POST .../request rings every signed-in agent console (assist_call.py). We then read how it
     stands every 2 s: answered -> join the room with no second tap (the agent's Join signal does
     the same through onMode, whichever comes first); declined / missed -> say so, offer to call
     again. The microphone is opened only once an agent has answered. */
  const reqUrl = (tail = '') => `${api}/api/cobrowse-assist/call/${encodeURIComponent(ctx.code)}/request${tail}`;

  function stopPolling() {
    clearInterval(pollTimer); pollTimer = 0;
    clearTimeout(giveUpTimer); giveUpTimer = 0;
  }

  function callEnded(t, s) {
    stopPolling();
    notice = { t, s };
    state = 'idle';
    paint();
  }

  async function callAgent() {
    if (!api || !ctx.code || state !== 'idle') return;
    notice = null; state = 'calling'; paint();
    window.AssistPill.attention();
    let r = null;
    try { r = await fetch(reqUrl(), { method: 'POST' }); } catch { /* offline */ }
    if (state !== 'calling') return;
    if (!r) return callEnded('The call service is unavailable', 'Please try again in a moment.');
    if (r.status === 429) return callEnded('Please wait a moment', 'You can call again in a few seconds.');
    if (r.status === 404) return callEnded('The call could not start', 'Your assistance session is not connected. Reload the page and try again.');
    if (!r.ok) return callEnded('The call could not start', 'Please try again in a moment.');
    const j = await r.json().catch(() => ({}));
    if (j.status === 'answered') { if (j.agent) ctx.agent = j.agent; return void answer(); }
    pollTimer = setInterval(checkRequest, 2000);
    // The server calls it missed after its ring time; this is only a backstop if polling fails.
    giveUpTimer = setTimeout(() => {
      if (state === 'calling') callEnded('No agent answered', 'All our agents are busy right now. Please try again in a minute.');
    }, ((j.left_s || 45) + 10) * 1000);
  }

  async function checkRequest() {
    if (state !== 'calling') return stopPolling();
    let j = null;
    try { j = await (await fetch(reqUrl())).json(); } catch { return; }   // try again next tick
    if (state !== 'calling' || !j) return;
    if (j.status === 'answered') { stopPolling(); if (j.agent) ctx.agent = j.agent; return void answer(); }
    if (j.status === 'declined') return callEnded('Your agent can’t take the call right now', 'Please try again in a minute.');
    if (j.status === 'missed' || j.status === 'none') return callEnded('No agent answered', 'All our agents are busy right now. Please try again in a minute.');
  }

  function cancelCall() {
    stopPolling();
    void fetch(reqUrl('/cancel'), { method: 'POST' }).catch(() => {});
    state = 'idle'; paint();
  }

  box.addEventListener('click', async (ev) => {
    const a = ev.target?.closest?.('[data-a]')?.getAttribute('data-a');
    if (!a) return;
    if (a === 'call') return callAgent();
    if (a === 'cancel') return cancelCall();
    if (a === 'dismiss') { notice = null; return paint(); }
    if (a === 'answer') return answer();
    if (a === 'decline' || a === 'close') { state = 'idle'; return paint(); }
    if (a === 'end') { send('end'); return leave(); }
    if (a === 'mute') { muted = !muted; try { await room?.localParticipant.setMicrophoneEnabled(!muted); } catch {} return paint(); }
    if (a === 'video-yes') { await camera(true); if (videoOn) send('video-accept'); else send('video-decline'); return; }
    if (a === 'video-no') { pendingVideoAsk = false; send('video-decline'); return paint(); }
    if (a === 'camera-off') { send('video-off'); return camera(false); }
  });

  window.AssistWebCall = {
    /** From the SDK's onControl: the agent joined (ring), or handed back to the bot (leave). */
    onMode(mode, next) {
      if (!api) return;
      if (next?.code) ctx.code = next.code;
      if (next?.agent) ctx.agent = next.agent;
      if (mode === 'join' || mode === 'takeover') {
        // The customer asked for this call: the agent answering IS their yes, so join at once.
        if (state === 'calling') { stopPolling(); void answer(); }
        else if (state === 'idle' && ctx.code) { state = 'ringing'; paint(); }
      } else if (state !== 'idle' && state !== 'calling') {
        leave();
      }
    },
    /** The agent left the session: end any call. A customer still calling keeps ringing the
     *  other consoles (the request lives on our backend, not on this agent). */
    hangup() { if (state !== 'idle' && state !== 'calling') { send('end'); leave(); } },
    /** A human agent's session is live on this page: offer "Call agent". */
    ready(next) {
      if (next?.code) ctx.code = next.code;
      canCall = true;
      if (state === 'idle') paint();
    },
    /** Assistance ended on this page: no call, no button. */
    close() {
      if (state === 'calling') cancelCall();
      else if (state !== 'idle') { send('end'); leave(); }
      canCall = false; notice = null; stopPolling(); paint();
    },
  };
})();
