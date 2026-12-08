/* =========================================================
 * TCM 2026 ARフォトフレーム
 *  - 選んだ会場で東京タワーまたはクリスマスピラミッドを検知して撮影を解放
 *  - 出現：くしゅまると相棒
 *  - 撮影：映像＋キャラ＋フレームを1枚に合成
 * ========================================================= */
(() => {
  'use strict';
  const C = window.TCM_CONFIG;
  if (C.ENV === 'production' && C.PUBLIC_URL && location.hostname.endsWith('.github.io')) {
    location.replace(C.PUBLIC_URL);
    return;
  }
  const Q = new URLSearchParams(location.search);
  const miniApp = Q.get('miniapp');
  const miniAppLiffId = Object.prototype.hasOwnProperty.call(C.MINI_APP_LIFF_IDS || {}, miniApp)
    ? C.MINI_APP_LIFF_IDS[miniApp] : '';
  const TEST = C.ENV === 'test';
  const DEBUG = TEST && Q.has('debug');
  const $ = (s) => document.querySelector(s);
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const angDiff = (a, b) => ((a - b + 540) % 360) - 180; // a-b を -180..180 に
  const normalizeHeading = angle => (angle + 360) % 360;
  const android = /Android/i.test(navigator.userAgent);
  const POSES = [
    { key: 'front', label: '正面' },
    { key: 'wave', label: '手を振る' },
    { key: 'side', label: '横向き' },
    { key: 'look_up', label: '見上げる' },
    { key: 'smile', label: '笑顔' }
  ];

  // ---------- state ----------
  const S = {
    sessionId: Math.random().toString(36).slice(2) + Date.now().toString(36),
    liffReady: false, inClient: false,
    stream: null,
    venue: null, nearbyVenue: null, pos: null, posAcc: null, locationDenied: false,
    heading: null, elev: null, compassPoor: false, motionAllowed: true,
    landmarkVisible: false, towerOffset: null, prog: 0, found: false,
    anchor: null,            // 発見時の heading/elev
    view: { x: 0, y: 0 },    // 平滑化した視点オフセット(px)
    pose: 0, facing: 'user',
    t0: performance.now(),
    lastPhoto: null, lastPhotoFile: null, lastPhotoUrl: null
  };

  // キャラクター状態（中心座標・画面比率ベース）
  const chars = {
    fairy:    { el: $('#ch-fairy'), artwork: null, aspect: 1,
                bx: 0.32, by: 0.40, hRatio: 0.12, drag: { x: 0, y: 0 }, scale: 1, x: 0, y: 0, w: 0, h: 0, rot: 0, alpha: 0, born: 0 },
    reindeer: { el: $('#ch-reindeer'), artwork: null, aspect: 1,
                bx: 0.64, by: 0.83, hRatio: 0.27, drag: { x: 0, y: 0 }, scale: 1, x: 0, y: 0, w: 0, h: 0, rot: 0, alpha: 0, born: 0, sy: 1 }
  };
  // 配置（画面比率）：自撮り時は顔を中央に空け、キャラを左右に寄せる
  const LAYOUT = {
    normal: { fairy: { bx: 0.32, by: 0.40, h: 0.12 }, reindeer: { bx: 0.64, by: 0.83, h: 0.27 } },
    selfie: { fairy: { bx: 0.20, by: 0.36, h: 0.10 }, reindeer: { bx: 0.75, by: 0.86, h: 0.21 } }
  };
  const imgCache = {};
  const loadImg = (src) => imgCache[src] || (imgCache[src] = new Promise((res, rej) => {
    const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src;
  }).catch(error => {
    delete imgCache[src];
    throw error;
  }));
  function loadPose(index) {
    const { key } = POSES[index];
    return Promise.all([loadImg(`fairy_${key}.webp?v=7`), loadImg(`reindeer_${key}.webp?v=7`)]);
  }
  POSES.forEach((_, index) => loadPose(index).catch(() => {}));

  function selectPose(index, [companion, kushumaru]) {
    for (const [character, artwork] of [[chars.fairy, companion], [chars.reindeer, kushumaru]]) {
      character.artwork = artwork;
      character.aspect = artwork.naturalWidth / artwork.naturalHeight;
      character.w = character.h * character.aspect;
      character.el.style.width = character.w + 'px';
      character.el.src = artwork.src;
    }
    S.pose = index;
    $('#pose-label').textContent = POSES[index].label;
  }

  // ---------- copy ----------
  const T = (k) => (C.COPY && C.COPY[k]) || '';
  document.querySelectorAll('[data-copy]').forEach(el => {
    const v = C.COPY && C.COPY[el.dataset.copy]; if (v) el.innerHTML = v;
  });

  // ---------- util ----------
  const toastEl = $('#toast'); let toastTimer;
  function toast(msg, ms = 2600) {
    toastEl.textContent = msg; toastEl.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toastEl.classList.remove('show'), ms);
  }
  function show(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.toggle('active', s.id === id));
  }

  // ---------- logging (GAS) ----------
  function log(event, extra = {}) {
    const body = {
      action: 'log', event, env: C.ENV, sessionId: S.sessionId, ts: new Date().toISOString(),
      inClient: S.inClient, ua: navigator.userAgent.slice(0, 180),
      lat: S.pos ? +S.pos.lat.toFixed(3) : null, lng: S.pos ? +S.pos.lng.toFixed(3) : null, // 約100m単位に丸める
      ...extra
    };
    if (DEBUG) console.log('[log]', body);
    if (!C.GAS_URL) return;
    try {
      fetch(C.GAS_URL, { method: 'POST', mode: 'no-cors', keepalive: true,
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body) });
    } catch (e) { /* noop */ }
  }

  // ---------- LIFF ----------
  async function initLiff() {
    const liffId = miniAppLiffId || C.LIFF_ID;
    if (!liffId || !window.liff) return;
    try {
      await liff.init({ liffId });
      S.liffReady = true; S.inClient = liff.isInClient();
      if (S.inClient && C.GAS_URL && liff.isLoggedIn()) {
        $('#photo-consent').hidden = false;
        $('#btn-send').hidden = false;
      }
    } catch (e) { console.warn('LIFF init failed', e); }
  }

  // ---------- sensors ----------
  async function requestMotionPermission() {
    const DOE = window.DeviceOrientationEvent;
    if (DOE && typeof DOE.requestPermission === 'function') {
      try { return (await DOE.requestPermission(true)) === 'granted'; } catch (e) { return false; }
    }
    return true;
  }
  // 背面カメラの光軸を地球座標へ変換する。画面の回転角は光軸を変えない。
  function onOrientation(e) {
    if (!Number.isFinite(e.beta) || !Number.isFinite(e.gamma)) return;
    const a = e.alpha * D2R, b = e.beta * D2R, g = e.gamma * D2R;
    const cA = Math.cos(a), sA = Math.sin(a), cB = Math.cos(b), sB = Math.sin(b), cG = Math.cos(g), sG = Math.sin(g);
    const vz = -cB * cG;
    const elev = Math.asin(clamp(vz, -1, 1)) * R2D;
    let heading;
    if (Number.isFinite(e.webkitCompassHeading)) {
      const accuracy = e.webkitCompassAccuracy;
      S.compassPoor = e.webkitCompassHeading < 0 || accuracy < 0 || accuracy > C.DETECT.maxHeadingError;
      if (S.compassPoor) {
        S.heading = null;
        S.elev = null;
        S.prog = 0;
        return;
      }
      heading = e.webkitCompassHeading + C.DETECT.magneticDeclination;
    } else if (Number.isFinite(e.alpha) && (e.absolute === true || e.type === 'deviceorientationabsolute')) {
      const vx = -(cG * sA * sB + cA * sG);
      const vy = -(sA * sG - cA * cG * sB);
      heading = Math.atan2(vx, vy) * R2D;
      if (android) heading += C.DETECT.magneticDeclination;
    }
    if (heading == null) return;
    S.compassPoor = false;
    heading = normalizeHeading(heading);
    S.heading = S.heading == null ? heading : normalizeHeading(S.heading + angDiff(heading, S.heading) * 0.25);
    S.elev = S.elev == null ? elev : lerp(S.elev, elev, 0.25);
  }
  let watchId = null;
  function startSensors() {
    if (S.venue.tower) {
      window.addEventListener('deviceorientationabsolute', onOrientation, true);
      window.addEventListener('deviceorientation', onOrientation, true);
    }
    if (navigator.geolocation) {
      watchId = navigator.geolocation.watchPosition(p => {
        S.pos = { lat: p.coords.latitude, lng: p.coords.longitude };
        S.posAcc = p.coords.accuracy;
        S.locationDenied = false;
        S.nearbyVenue = hasUsablePosition()
          ? C.VENUES.find(venue => distanceAndBearing(S.pos, venue.center).dist <= C.DETECT.venueRadius) || null
          : null;
      }, err => {
        S.pos = null;
        S.posAcc = null;
        S.nearbyVenue = null;
        S.locationDenied = err.code === 1;
      }, { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 });
    } else {
      S.locationDenied = true;
    }
  }
  function stopSensors() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = null;
    window.removeEventListener('deviceorientationabsolute', onOrientation, true);
    window.removeEventListener('deviceorientation', onOrientation, true);
    S.pos = null;
    S.posAcc = null;
    S.nearbyVenue = null;
    S.locationDenied = false;
    S.heading = null;
    S.elev = null;
    S.compassPoor = false;
  }
  function hasUsablePosition() {
    return !!S.pos && Number.isFinite(S.posAcc) && S.posAcc <= C.DETECT.maxPositionError;
  }
  function distanceAndBearing(from, to) {
    const φ1 = from.lat * D2R, φ2 = to.lat * D2R, Δλ = (to.lng - from.lng) * D2R, Δφ = φ2 - φ1;
    const y = Math.sin(Δλ) * Math.cos(φ2);
    const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
    const bearing = normalizeHeading(Math.atan2(y, x) * R2D);
    const h = Math.sin(Δφ / 2) ** 2 + Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) ** 2;
    const dist = 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
    return { bearing, dist };
  }
  function towerGeometry(to) {
    const { bearing, dist } = distanceAndBearing(S.pos, to);
    const elevTop = Math.atan2(to.height - 1.5, dist) * R2D;
    const elevDeck = Math.atan2(to.deckHeight - 1.5, dist) * R2D;
    return { bearing, dist, elevTop, elevDeck };
  }
  function selectVenue(venue) {
    if (S.venue === venue) return;
    S.venue = venue;
    S.landmarkVisible = false;
    S.prog = 0;
    lastSample = -Infinity;
    $('#target-icon').textContent = venue?.icon || '';
    if ($('#screen-ar').classList.contains('active')) renderFrameOverlay();
  }

  // ---------- camera ----------
  const video = $('#cam');
  function stopCamera() {
    S.stream?.getTracks().forEach(track => track.stop());
    S.stream = null;
    video.srcObject = null;
  }
  async function startCamera(facing, switching = false) {
    const previous = S.stream?.getVideoTracks()[0]?.getSettings?.();
    stopCamera();
    const constraints = mode => ({
      audio: false, video: { facingMode: mode, width: { ideal: 1920 }, height: { ideal: 1080 } }
    });
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints({ exact: facing }));
    } catch (e) {
      if (!['OverconstrainedError', 'NotFoundError'].includes(e.name)) throw e;
      stream = await navigator.mediaDevices.getUserMedia(constraints({ ideal: facing }));
    }
    const settings = stream.getVideoTracks()[0]?.getSettings?.() || {};
    if (switching && ((settings.facingMode && settings.facingMode !== facing) ||
        (previous?.deviceId && settings.deviceId === previous.deviceId))) {
      stream.getTracks().forEach(track => track.stop());
      throw new Error('Requested camera is unavailable');
    }
    S.stream = stream;
    S.facing = settings.facingMode || facing;
    video.srcObject = S.stream;
    video.classList.toggle('mirror', S.facing === 'user');
    await video.play().catch(() => {});
  }
  // インカメラ時はカメラが逆向き：方位+180°、仰角は反転
  const selfie = () => S.facing === 'user';
  function camHeading() { return S.heading == null ? null : selfie() ? (S.heading + 180) % 360 : S.heading; }
  function camElev() { return S.elev == null ? null : selfie() ? -S.elev : S.elev; }

  function cameraCrop(aspect) {
    const width = Math.min(video.videoWidth, video.videoHeight * aspect);
    const height = Math.min(video.videoHeight, video.videoWidth / aspect);
    return { x: (video.videoWidth - width) / 2, y: (video.videoHeight - height) / 2, width, height };
  }

  // 両側の背景と明るさが異なる細い輪郭を、縦に連続して探す。
  // 赤や白を必須にせず、昼の逆光や色が変わる照明でも同じ形を拾う。
  function findTowerOffset(pixels) {
    const size = 48, bandHeight = 6;
    const bands = Array.from({ length: size / bandHeight }, () => new Uint8Array(size));
    const brightness = new Float32Array(size);
    for (let row = 0; row < size; row++) {
      for (let col = 0; col < size; col++) {
        const i = (row * size + col) * 4;
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        brightness[col] = 0.36 * r + 0.42 * g + 0.22 * b;
      }
      for (let col = 2; col < size - 2; col++) {
        const left = brightness[Math.max(0, col - 5)];
        const right = brightness[Math.min(size - 1, col + 5)];
        const a = brightness[col] - left, b = brightness[col] - right;
        if (a * b > 0 && Math.min(Math.abs(a), Math.abs(b)) >= 13 && Math.abs(left - right) < 30) {
          bands[Math.floor(row / bandHeight)][col]++;
        }
      }
    }
    let best = null;
    for (let col = 2; col < size - 2; col++) {
      let score = 0, run = 0, weightedX = 0;
      let narrow = size, wide = 0;
      for (const band of bands) {
        let peak = col;
        for (let x = Math.max(2, col - 4); x <= Math.min(size - 3, col + 4); x++) {
          if (band[x] > band[peak] || (band[x] === band[peak] && Math.abs(x - col) < Math.abs(peak - col))) peak = x;
        }
        if (band[peak] < 2) {
          score = run = weightedX = 0;
          narrow = size;
          wide = 0;
          continue;
        }
        // 幅が一定の街灯や支柱を除き、細い鉄塔と幅のある展望台を手がかりにする。
        let width = 0;
        for (let x = Math.max(2, peak - 5); x <= Math.min(size - 3, peak + 5); x++) {
          if (band[x] >= 2) width++;
        }
        narrow = Math.min(narrow, width);
        wide = Math.max(wide, width);
        run++;
        score += band[peak];
        weightedX += peak * band[peak];
        if (run >= 3 && score >= 13 && wide - narrow >= 2 && (!best || score > best.score)) {
          best = { score, x: weightedX / score };
        }
      }
    }
    return best ? (best.x / (size - 1) - 0.5) * 2 : null;
  }

  // 木肌と照明の横幅を行ごとに測り、羽根の下でいったん細くなってから段が重なる形を探す。
  function hasPyramidProfile(pixels) {
    const size = 96;
    const rows = new Float32Array(size);
    for (let y = 0; y < size; y++) {
      let left = 0, right = 0, edges = 0;
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4;
        const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
        const wood = r >= 65 && r >= g * 1.13 && r >= b * 1.35 && g >= r * 0.43 && r - b > 20;
        if (!wood) continue;
        if (x < 12 || x >= size - 12) edges++;
        else if (x < size / 2) left++;
        else right++;
      }
      // 両側に見える幅を使い、端まで広がる照明や背景を差し引く。
      rows[y] = Math.max(0, Math.min(left, right) * 2 - edges * 2);
    }
    const profile = rows.map((value, row) => (value * 2 + (rows[row - 1] ?? value) + (rows[row + 1] ?? value)) / 4);
    for (let fan = 5; fan < 37; fan++) {
      if (profile[fan] < 14) continue;
      const neck = profile.indexOf(Math.min(...profile.slice(fan + 5, fan + 21)), fan + 5);
      if (profile[neck] < 4 || profile[neck] > profile[fan] * 0.82 || profile[fan] - profile[neck] < 5) continue;
      let tiers = 0, previous = neck;
      for (let row = neck + 5; row < 86; row++) {
        const width = profile[row];
        const above = Math.min(...profile.slice(row - 5, row - 1));
        const below = Math.min(...profile.slice(row + 2, row + 6));
        if (row - previous < 6 || width < 12 || width < profile[previous] * 0.82) continue;
        if (width - Math.max(above, below) < 4) continue;
        tiers++;
        previous = row;
        if (tiers >= 2) return true;
      }
    }
    return false;
  }

  const sampleCv = document.createElement('canvas');
  const sampleCtx = sampleCv.getContext('2d', { willReadFrequently: true });
  let lastSample = -Infinity;
  function sampleLandmark(now, pyramid) {
    if (now - lastSample < 125) return;
    lastSample = now;
    const { x, y, width, height } = cameraCrop(innerWidth / innerHeight);
    const size = pyramid ? 96 : 48;
    const inset = pyramid ? 0.10 : 0.02;
    if (sampleCv.width !== size) sampleCv.width = sampleCv.height = size;
    sampleCtx.drawImage(video, x + width * inset, y + height * (pyramid ? 0.05 : 0),
      width * (1 - inset * 2), height * (pyramid ? 0.86 : 0.70), 0, 0, size, size);
    const pixels = sampleCtx.getImageData(0, 0, size, size).data;
    const offset = pyramid ? null : findTowerOffset(pixels);
    if (offset != null && S.towerOffset != null && Math.abs(offset - S.towerOffset) > 0.25) S.prog = 0;
    S.towerOffset = offset;
    S.landmarkVisible = pyramid ? hasPyramidProfile(pixels)
      : offset != null && Math.abs(offset) <= (selfie() ? 0.72 : 0.46);
  }

  // ---------- detection & HUD ----------
  const ringProg = $('#ring-prog'), arrowEl = $('#arrow'), hintEl = $('#hint'), hud = $('#hud');
  const shutter = $('#btn-shutter'), flip = $('#btn-flip'), swap = $('#btn-swap'), externalAr = $('#btn-external-ar');
  function updateFlipLabel() {
    const label = selfie() ? '外カメラに切替' : 'インカメラに切替';
    $('#flip-label').textContent = label;
    flip.setAttribute('aria-label', label);
  }
  const guideAngles = { hintTurnLeft: -90, hintTurnRight: 90, hintUp: 0, hintDown: 180 };
  const RING_LEN = 276.5;
  let hideHudTimer;
  function setHint(key) {
    const message = T(key).replace('{landmark}', S.venue?.landmark || '目印').replace('{venue}', S.nearbyVenue?.name || '');
    if (hintEl.textContent !== message) hintEl.textContent = message;
  }

  function detect(now, dt) {
    const here = !!S.venue && S.venue === S.nearbyVenue;
    const pyramid = here && !S.venue.tower;
    const g = here && S.venue.tower ? towerGeometry(S.venue.tower) : null;
    const cameraHeading = camHeading(), cameraElev = camElev();
    const canGuide = !!g && cameraHeading != null && cameraElev != null;
    const dh = canGuide ? angDiff(g.bearing, cameraHeading) : 0;
    const low = canGuide ? g.elevDeck - C.DETECT.elevMargin : 0;
    const high = canGuide ? g.elevTop + C.DETECT.elevMargin : 0;
    const dv = canGuide ? clamp(cameraElev, low, high) - cameraElev : 0;
    // コンパスは大きく外れた向きを除外し、見えている目印の位置を案内に優先する。
    const inView = canGuide && Math.abs(dh) <= C.DETECT.towerViewTolerance && Math.abs(dv) <= 15;
    if ((inView || pyramid) && S.stream && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
      sampleLandmark(now, pyramid);
    } else {
      S.landmarkVisible = false;
      S.towerOffset = null;
      lastSample = -Infinity;
    }
    S.prog = S.landmarkVisible ? Math.min(S.prog + dt / C.DETECT.holdSeconds, 1) : 0;
    ringProg.style.strokeDashoffset = RING_LEN * (1 - S.prog);
    const motionUnavailable = !!g && S.heading == null && (!S.motionAllowed || now - S.t0 > 3000);
    externalAr.hidden = !(S.inClient && (S.locationDenied || motionUnavailable));
    const mirror = selfie() ? -1 : 1;
    let hint = selfie() ? (pyramid ? 'hintSelfiePyramid' : 'hintSelfieSearch')
      : (pyramid ? 'hintPyramid' : 'hintSearch');
    if (S.locationDenied) hint = 'hintLocationPermission';
    else if (!hasUsablePosition()) hint = 'hintLocate';
    else if (!here) hint = S.nearbyVenue ? 'hintOtherVenue' : 'hintFar';
    else if (g && S.compassPoor) hint = 'hintCompass';
    else if (motionUnavailable) hint = 'hintNoSensor';
    else if (S.landmarkVisible) hint = 'hintAlmost';
    else if (!selfie() || Math.abs(dh) < 90) {
      if (S.towerOffset != null) hint = S.towerOffset * mirror < 0 ? 'hintTurnLeft' : 'hintTurnRight';
      else if (Math.abs(dh) > C.DETECT.headingTolerance) hint = dh * mirror < 0 ? 'hintTurnLeft' : 'hintTurnRight';
      else if (dv > 0) hint = 'hintUp';
      else if (dv < 0) hint = 'hintDown';
    }
    const angle = guideAngles[hint];
    arrowEl.style.opacity = canGuide || pyramid ? 1 : 0.35;
    arrowEl.classList.toggle('center-guide', angle == null);
    arrowEl.classList.toggle('target', S.landmarkVisible);
    arrowEl.style.transform = angle == null ? '' : `rotate(${angle}deg)`;
    setHint(hint);

    if (DEBUG) {
      $('#debug').hidden = false;
      $('#debug').textContent =
        `pos ${S.pos ? S.pos.lat.toFixed(5) + ',' + S.pos.lng.toFixed(5) + ' ±' + Math.round(S.posAcc) + 'm' : '-'}\n` +
        `target ${S.venue?.name || '-'} ${g ? `${Math.round(g.dist)}m ${g.bearing.toFixed(1)}°` : ''}\n` +
        `heading ${S.heading == null ? '-' : S.heading.toFixed(1)} elev ${S.elev == null ? '-' : S.elev.toFixed(1)}\n` +
        `dh ${dh.toFixed(1)} dv ${dv.toFixed(1)} image ${S.landmarkVisible} prog ${S.prog.toFixed(2)}`;
    }
    if (S.prog >= 1) onFound(g);
  }

  function onFound(g) {
    if (S.found) return;
    S.found = true;
    S.anchor = { heading: camHeading(), elev: camElev(), facing: S.facing };
    S.view = { x: 0, y: 0 };
    const now = performance.now();
    chars.fairy.born = now; chars.reindeer.born = now + 450;
    Object.values(chars).forEach(c => { c.drag = { x: 0, y: 0 }; c.scale = 1; c.el.classList.add('on'); });
    burst();
    setHint('hintFound');
    toast(T('toastFound'));
    hideHudTimer = setTimeout(() => hud.classList.add('hidden'), 1600);
    shutter.disabled = false;
    swap.disabled = false;
    if (navigator.vibrate) navigator.vibrate([30, 40, 60]);
    log('found', { dist: g ? Math.round(g.dist) : null, viaSensor: S.heading != null });
  }
  function resetSearch() {
    clearTimeout(hideHudTimer);
    S.found = false; S.prog = 0; S.landmarkVisible = false; S.anchor = null;
    lastSample = -Infinity;
    S.towerOffset = null;
    swap.disabled = true;
    Object.values(chars).forEach(c => { c.el.classList.remove('on'); c.alpha = 0; });
    hud.classList.remove('hidden'); shutter.disabled = true;
  }
  function burst() {
    const b = $('#burst'); b.innerHTML = '';
    for (let i = 0; i < 28; i++) {
      const s = document.createElement('i');
      const ang = Math.random() * Math.PI * 2, r = 80 + Math.random() * 140;
      s.style.setProperty('--dx', Math.cos(ang) * r + 'px'); s.style.setProperty('--dy', Math.sin(ang) * r + 'px');
      s.style.animationDelay = (Math.random() * 0.15) + 's';
      if (i % 3 === 0) s.style.background = '#F0A8C8';
      b.appendChild(s);
    }
  }

  // ---------- character animation ----------
  const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };
  function animateChars(now) {
    const vw = innerWidth, vh = innerHeight;
    // 疑似ワールド固定：発見時の向きからのズレだけキャラをずらす
    if (S.found && S.anchor && S.anchor.heading != null && S.heading != null) {
      const pxPerDeg = vw / 55, sgn = selfie() ? 1 : -1; // インカメラは鏡像表示なので左右の動きが逆
      const tx = clamp(sgn * angDiff(camHeading(), S.anchor.heading) * pxPerDeg, -vw * 0.7, vw * 0.7);
      const ty = clamp((camElev() - S.anchor.elev) * pxPerDeg, -vh * 0.5, vh * 0.5);
      S.view.x = lerp(S.view.x, tx, 0.2); S.view.y = lerp(S.view.y, ty, 0.2);
    }
    const t = now / 1000;

    // 妖精：空をふわふわ飛ぶ（8の字＋上下）
    const L = selfie() ? LAYOUT.selfie : LAYOUT.normal;
    const f = chars.fairy;
    f.bx = lerp(f.bx, L.fairy.bx, 0.08); f.by = lerp(f.by, L.fairy.by, 0.08); f.hRatio = lerp(f.hRatio, L.fairy.h, 0.08);
    const r0 = chars.reindeer;
    r0.bx = lerp(r0.bx, L.reindeer.bx, 0.08); r0.by = lerp(r0.by, L.reindeer.by, 0.08); r0.hRatio = lerp(r0.hRatio, L.reindeer.h, 0.08);
    f.h = vh * f.hRatio * f.scale; f.w = f.h * f.aspect;
    {
      const k = clamp((now - f.born) / 1400, 0, 1), e = easeOutBack(k);
      const enterX = lerp(vw * 1.2, 0, e), enterY = lerp(-vh * 0.25, 0, e);
      const fx = Math.sin(t * 0.7) * vw * 0.10, fy = Math.sin(t * 1.4) * vh * 0.025 + Math.sin(t * 2.3) * vh * 0.008;
      f.x = vw * f.bx + fx + enterX + S.view.x + f.drag.x;
      f.y = vh * f.by + fy + enterY + S.view.y + f.drag.y;
      f.rot = Math.cos(t * 0.7) * 10 + (1 - k) * -25;
      f.alpha = S.found ? clamp(k * 2, 0, 1) : 0;
      if (S.found && Math.random() < 0.18) trail(f);
    }
    // くしゅまる：地面寄り。ぴょこっと出て、ときどき小さく跳ねる
    const r = chars.reindeer;
    r.h = vh * r.hRatio * r.scale; r.w = r.h * r.aspect;
    {
      const k = clamp((now - r.born) / 900, 0, 1), e = easeOutBack(k);
      const cyc = (t % 3.2) / 3.2;
      let hop = 0, sq = 1;
      if (cyc > 0.70 && cyc < 0.78) sq = 1 - Math.sin((cyc - 0.70) / 0.08 * Math.PI) * 0.06;  // しゃがむ
      if (cyc >= 0.78 && cyc < 0.95) hop = Math.sin((cyc - 0.78) / 0.17 * Math.PI) * vh * 0.035; // 小ジャンプ
      r.sy = sq;
      r.x = vw * r.bx + S.view.x + r.drag.x;
      r.y = vh * r.by + (1 - e) * vh * 0.45 - hop + S.view.y + r.drag.y;
      r.rot = Math.sin(t * 1.6) * 2.5;
      r.alpha = S.found && now > r.born ? 1 : 0;
    }
    for (const c of [f, r]) {
      c.el.style.width = c.w + 'px'; c.el.style.height = c.h + 'px';
      c.el.style.opacity = c.alpha;
      const sy = c.sy || 1;
      // 基準点：相棒は中心、くしゅまるは足元
      const oy = c === r ? -c.h : -c.h / 2;
      c.el.style.transformOrigin = c === r ? '50% 100%' : '50% 50%';
      c.el.style.transform = `translate(${c.x - c.w / 2}px, ${c.y + oy}px) rotate(${c.rot}deg) scaleY(${sy})`;
    }
  }
  let lastTrail = 0;
  function trail(f) {
    const now = performance.now(); if (now - lastTrail < 90) return; lastTrail = now;
    const s = document.createElement('i');
    s.className = 'sp';
    s.style.cssText = `position:absolute;left:${f.x - f.w * 0.1 + (Math.random() - .5) * f.w * .4}px;top:${f.y + f.h * 0.2}px;width:6px;height:6px;border-radius:50%;` +
      `background:${Math.random() < .5 ? '#F3DFA2' : '#F0A8C8'};box-shadow:0 0 8px #fff;pointer-events:none;transition:transform 1.2s ease-out,opacity 1.2s;`;
    $('#stage').appendChild(s);
    requestAnimationFrame(() => { s.style.transform = `translate(${(Math.random() - .5) * 30}px, ${20 + Math.random() * 30}px) scale(.3)`; s.style.opacity = 0; });
    setTimeout(() => s.remove(), 1300);
  }

  // ドラッグで移動・ピンチで拡大縮小
  function bindGestures(c) {
    const pts = new Map(); let start = null;
    c.el.addEventListener('pointerdown', (e) => {
      c.el.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      start = { drag: { ...c.drag }, scale: c.scale, pts: new Map(pts) };
    });
    c.el.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId) || !start) return;
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
      const a = [...pts.values()], b = [...start.pts.values()];
      if (a.length === 1 && b.length >= 1) {
        c.drag.x = start.drag.x + (a[0].x - b[0].x); c.drag.y = start.drag.y + (a[0].y - b[0].y);
      } else if (a.length >= 2 && b.length >= 2) {
        const d0 = Math.hypot(b[0].x - b[1].x, b[0].y - b[1].y), d1 = Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
        c.scale = clamp(start.scale * d1 / d0, 0.5, 2.2);
      }
    });
    const end = (e) => { pts.delete(e.pointerId); start = { drag: { ...c.drag }, scale: c.scale, pts: new Map(pts) }; };
    c.el.addEventListener('pointerup', end); c.el.addEventListener('pointercancel', end);
  }
  Object.values(chars).forEach(bindGestures);

  // ---------- frame (live overlay & capture 共通) ----------
  const frameCv = $('#frame');
  function spacedText(ctx, text, cx, y, spacing) {
    const chars = [...text]; const widths = chars.map(ch => ctx.measureText(ch).width);
    const total = widths.reduce((a, b) => a + b, 0) + spacing * (chars.length - 1);
    let x = cx - total / 2; const align = ctx.textAlign; ctx.textAlign = 'left';
    chars.forEach((ch, i) => { ctx.fillText(ch, x, y); x += widths[i] + spacing; });
    ctx.textAlign = align;
  }
  function star4(ctx, x, y, r, color) {
    ctx.save(); ctx.translate(x, y); ctx.fillStyle = color; ctx.beginPath();
    for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4 - Math.PI / 2, rr = i % 2 ? r * 0.28 : r; ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr); }
    ctx.closePath(); ctx.fill(); ctx.restore();
  }
  function drawFrame(ctx, w, h) {
    const u = w / 100; // 1u = 幅の1%
    // 上下のグラデーション
    let gr = ctx.createLinearGradient(0, 0, 0, h * 0.24);
    gr.addColorStop(0, 'rgba(10,20,42,0.85)'); gr.addColorStop(1, 'rgba(10,20,42,0)');
    ctx.fillStyle = gr; ctx.fillRect(0, 0, w, h * 0.24);
    gr = ctx.createLinearGradient(0, h * 0.82, 0, h);
    gr.addColorStop(0, 'rgba(10,20,42,0)'); gr.addColorStop(1, 'rgba(10,20,42,0.8)');
    ctx.fillStyle = gr; ctx.fillRect(0, h * 0.82, w, h * 0.18);

    // 金の二重罫
    const m = 3.2 * u;
    const gold = ctx.createLinearGradient(0, 0, w, h);
    gold.addColorStop(0, '#F3DFA2'); gold.addColorStop(0.5, '#C9A04E'); gold.addColorStop(1, '#F3DFA2');
    ctx.strokeStyle = gold; ctx.lineWidth = 0.45 * u; ctx.strokeRect(m, m, w - 2 * m, h - 2 * m);
    ctx.lineWidth = 0.18 * u; ctx.strokeRect(m + 1.1 * u, m + 1.1 * u, w - 2 * m - 2.2 * u, h - 2 * m - 2.2 * u);
    // 角の星
    [[m, m], [w - m, m], [m, h - m], [w - m, h - m]].forEach(([x, y]) => star4(ctx, x, y, 3 * u, '#F3DFA2'));

    // ガーランド（電球）
    const gy = m + 1.1 * u, sag = 5.5 * u, n = 15;
    ctx.strokeStyle = 'rgba(243,223,162,0.7)'; ctx.lineWidth = 0.25 * u; ctx.beginPath();
    for (let i = 0; i <= 40; i++) { const t = i / 40; const x = m + 1.1 * u + t * (w - 2 * m - 2.2 * u); const y = gy + Math.sin(t * Math.PI) * sag; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
    const bulbColors = ['#F3DFA2', '#F0A8C8', '#FFFFFF', '#E9B55A'];
    for (let i = 1; i < n; i++) {
      const t = i / n; const x = m + 1.1 * u + t * (w - 2 * m - 2.2 * u); const y = gy + Math.sin(t * Math.PI) * sag + 1.2 * u;
      ctx.save(); ctx.shadowColor = bulbColors[i % 4]; ctx.shadowBlur = 2.2 * u;
      ctx.fillStyle = bulbColors[i % 4]; ctx.beginPath(); ctx.ellipse(x, y, 0.8 * u, 1.1 * u, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }

    // タイトル
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 1.5 * u;
    ctx.fillStyle = '#F3DFA2';
    ctx.font = `700 ${3.6 * u}px "Cormorant Garamond", serif`;
    spacedText(ctx, 'TOKYO', w / 2, 17 * u, 1.6 * u);
    ctx.font = `700 ${7.2 * u}px "Cormorant Garamond", serif`;
    spacedText(ctx, 'CHRISTMAS MARKET', w / 2, 24.5 * u, 0.35 * u);
    // タイトル下に撮影した会場を入れる。GPSを取得中は年号を表示する。
    const y3 = 31.5 * u;
    const caption = S.venue ? `2026 in ${S.venue.name}` : '2026';
    ctx.font = `700 ${4.2 * u}px "Zen Maru Gothic", sans-serif`;
    ctx.fillStyle = '#FDF3E3';
    ctx.fillText(caption, w / 2, y3);
    // 区切り線
    ctx.textAlign = 'center';
    ctx.strokeStyle = 'rgba(243,223,162,0.8)'; ctx.lineWidth = 0.2 * u;
    ctx.beginPath(); ctx.moveTo(w / 2 - 22 * u, 15.8 * u); ctx.lineTo(w / 2 - 9 * u, 15.8 * u); ctx.moveTo(w / 2 + 9 * u, 15.8 * u); ctx.lineTo(w / 2 + 22 * u, 15.8 * u); ctx.stroke();
    ctx.restore();

    // 下部ハッシュタグ
    ctx.save();
    ctx.fillStyle = '#F3DFA2'; ctx.font = `500 ${2.9 * u}px "Zen Maru Gothic", sans-serif`;
    ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = u;
    ctx.fillText('#東京クリスマスマーケット', w / 2, h - m - 3.2 * u);
    ctx.restore();

    // 雪の粒（固定配置）
    ctx.save(); ctx.fillStyle = 'rgba(255,255,255,0.85)';
    const seed = [[8, 36], [92, 40], [6, 60], [95, 66], [12, 84], [88, 86], [18, 44], [83, 52], [5, 74], [96, 78]];
    seed.forEach(([px, py], i) => { ctx.beginPath(); ctx.arc(px * u, py / 100 * h, (i % 3 + 1) * 0.35 * u, 0, Math.PI * 2); ctx.fill(); });
    ctx.restore();
  }
  function renderFrameOverlay() {
    const dpr = Math.min(devicePixelRatio || 1, 2), w = innerWidth, h = innerHeight;
    frameCv.width = w * dpr; frameCv.height = h * dpr;
    const ctx = frameCv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    drawFrame(ctx, w, h);
  }
  addEventListener('resize', () => { if ($('#screen-ar').classList.contains('active')) renderFrameOverlay(); });

  // ---------- capture ----------
  function capture() {
    const vw = innerWidth, vh = innerHeight;
    const W = 1080, H = Math.round(W * vh / vw), k = W / vw;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d');
    // 映像（object-fit: cover を再現）
    if (video.readyState >= 2 && video.videoWidth && video.videoHeight) {
      const { x, y, width, height } = cameraCrop(W / H);
      if (selfie()) { ctx.save(); ctx.translate(W, 0); ctx.scale(-1, 1); }
      ctx.drawImage(video, x, y, width, height, 0, 0, W, H);
      if (selfie()) ctx.restore();
    } else { throw new Error('Camera frame unavailable'); }
    // キャラクター
    for (const c of [chars.reindeer, chars.fairy]) {
      if (!c.alpha) continue;
      ctx.save(); ctx.globalAlpha = c.alpha;
      const isR = c === chars.reindeer;
      ctx.translate(c.x * k, c.y * k);
      ctx.rotate(c.rot * D2R); ctx.scale(1, c.sy || 1);
      ctx.drawImage(c.artwork, -c.w * k / 2, isR ? -c.h * k : -c.h * k / 2, c.w * k, c.h * k);
      ctx.restore();
    }
    drawFrame(ctx, W, H);
    return cv.toDataURL('image/jpeg', 0.9);
  }

  // ---------- main loop ----------
  let last = performance.now(), running = false, frameRequest = null;
  function loop(now) {
    if (!running) return;
    const dt = Math.min((now - last) / 1000, 0.1); last = now;
    if (!S.found) detect(now, dt);
    animateChars(now);
    frameRequest = requestAnimationFrame(loop);
  }

  // ---------- flows ----------
  const venueButtons = C.VENUES.map(venue => ({ venue, button: $(`#start-${venue.id}`) }));
  const changeButtons = [$('#btn-change-venue'), $('#btn-result-venue')];

  function enableVenueChoice(enabled) {
    for (const { button } of venueButtons) button.disabled = !enabled;
  }
  async function start(venue) {
    enableVenueChoice(false);
    $('#btn-external').hidden = true;
    S.motionAllowed = !venue.tower || await requestMotionPermission();
    try { selectPose(0, await loadPose(0)); }
    catch (e) {
      enableVenueChoice(true);
      toast('キャラクター画像を読み込めませんでした。もう一度お試しください。', 4000);
      return;
    }
    try { await startCamera('user'); }
    catch (e) {
      enableVenueChoice(true);
      if (S.inClient) $('#btn-external').hidden = false;
      toast('カメラを起動できませんでした。設定をご確認ください。', 4000);
      log('camera_error', { msg: String(e && e.name) });
      return;
    }
    selectVenue(venue);
    startSensors();
    await Promise.all([
      document.fonts.load('700 40px "Cormorant Garamond"'), document.fonts.load('italic 600 40px "Cormorant Garamond"'),
      document.fonts.load('700 40px "Zen Maru Gothic"'), document.fonts.load('500 40px "Zen Maru Gothic"')
    ]).catch(() => {});
    show('screen-ar'); renderFrameOverlay();
    updateFlipLabel();
    flip.disabled = false;
    if (TEST) $('#btn-force').hidden = false;
    S.t0 = performance.now();
    running = true; last = performance.now(); frameRequest = requestAnimationFrame(loop);
    log('start', { motionOk: S.motionAllowed });
  }

  function returnToVenueChoice() {
    if (!running) return;
    running = false;
    cancelAnimationFrame(frameRequest);
    stopSensors();
    stopCamera();
    flip.disabled = true;
    S.lastPhoto = S.lastPhotoFile = S.lastPhotoUrl = null;
    $('#result-img').removeAttribute('src');
    clearTimeout(toastTimer);
    toastEl.classList.remove('show');
    const lastChoice = venueButtons.find(item => item.venue === S.venue);
    show('screen-start');
    resetSearch();
    selectVenue(null);
    enableVenueChoice(true);
    lastChoice.button.focus();
  }
  for (const { button, venue } of venueButtons) button.addEventListener('click', () => start(venue));
  for (const button of changeButtons) button.addEventListener('click', returnToVenueChoice);
  function openExternalBrowser() {
    const miniAppQuery = miniAppLiffId ? `?miniapp=${encodeURIComponent(miniApp)}` : '';
    liff.openWindow({ url: location.origin + location.pathname + miniAppQuery, external: true });
  }
  $('#btn-external').addEventListener('click', openExternalBrowser);
  externalAr.addEventListener('click', openExternalBrowser);
  if (TEST) $('#btn-force').addEventListener('click', () => onFound(null));
  $('#btn-reset').addEventListener('click', resetSearch);
  flip.addEventListener('click', async () => {
    if (flip.disabled) return;
    flip.disabled = true;
    shutter.disabled = true;
    S.prog = 0;
    S.landmarkVisible = false;
    S.towerOffset = null;
    lastSample = -Infinity;
    changeButtons.forEach(button => { button.disabled = true; });
    const previous = S.facing;
    const next = previous === 'user' ? 'environment' : 'user';
    try {
      await startCamera(next, true);
      if (S.found && S.anchor) S.anchor = { heading: camHeading(), elev: camElev(), facing: S.facing }; // 向きの基準を取り直す
      S.view = { x: 0, y: 0 };
      toast(S.facing === 'user' ? (S.found ? T('toastSelfie') : 'インカメラに切り替えました') : T('toastBack'), 1800);
      log('flip', { facing: S.facing });
    } catch (e) { toast('カメラを切り替えられませんでした'); try { await startCamera(previous); } catch (_) {} }
    finally {
      updateFlipLabel();
      flip.disabled = false;
      shutter.disabled = !S.found || !S.stream;
      changeButtons.forEach(button => { button.disabled = false; });
    }
  });
  swap.addEventListener('click', async () => {
    if (swap.disabled || shutter.disabled) return;
    swap.disabled = true;
    const next = (S.pose + 1) % POSES.length;
    try {
      const artwork = await loadPose(next);
      if (S.found && !shutter.disabled) selectPose(next, artwork);
    } catch (e) {
      toast('ポーズ画像を読み込めませんでした。もう一度お試しください。');
    } finally { swap.disabled = !S.found; }
  });
  shutter.addEventListener('click', async () => {
    if (!S.found || shutter.disabled || !S.stream) return;
    shutter.disabled = true;
    flip.disabled = true;
    changeButtons.forEach(button => { button.disabled = true; });
    const fl = document.createElement('div'); fl.className = 'flash'; $('#screen-ar').appendChild(fl); setTimeout(() => fl.remove(), 400);
    try {
      S.lastPhoto = capture();
      S.lastPhotoFile = await dataUrlToFile(S.lastPhoto);
      S.lastPhotoUrl = null;
      $('#chk-consent').checked = false;
      $('#result-img').src = S.lastPhoto; $('#result-msg').textContent = '';
      show('screen-result'); log('capture', { pose: S.pose });
    } catch (e) { toast('撮影できませんでした。もう一度お試しください。'); }
    finally {
      shutter.disabled = !S.found;
      flip.disabled = false;
      changeButtons.forEach(button => { button.disabled = false; });
    }
  });
  $('#btn-retake').addEventListener('click', () => { show('screen-ar'); renderFrameOverlay(); });

  async function dataUrlToFile(d) {
    const name = `tcm2026_${S.venue.id}.jpg`;
    const blob = await (await fetch(d)).blob();
    return new File([blob], name, { type: 'image/jpeg' });
  }
  $('#btn-share').addEventListener('click', async () => {
    log('share_tap');
    try {
      const file = S.lastPhotoFile;
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], text: '#東京クリスマスマーケット' }); log('share_done', { via: 'webshare' }); return;
      }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    if (S.liffReady && S.lastPhotoUrl && liff.isApiAvailable && liff.isApiAvailable('shareTargetPicker')) {
      try {
        await liff.shareTargetPicker([{ type: 'image', originalContentUrl: S.lastPhotoUrl, previewImageUrl: S.lastPhotoUrl }]);
        log('share_done', { via: 'shareTargetPicker' }); return;
      } catch (e) { /* fallthrough */ }
    }
    if (!S.inClient) { // 通常ブラウザならダウンロード
      const a = document.createElement('a'); a.href = S.lastPhoto; a.download = S.lastPhotoFile.name; a.click();
    }
    toast(T('shareFallback'));
  });

  $('#btn-send').addEventListener('click', async () => {
    const msg = $('#result-msg');
    if (!$('#chk-consent').checked) { toast(T('sendNeedConsent')); return; }
    if (!C.GAS_URL || !S.inClient || !liff.isLoggedIn()) return;
    try {
      const fr = await liff.getFriendship();
      if (!fr.friendFlag) {
        msg.innerHTML = T('sendNeedFriend') + (C.OA_ADD_FRIEND_URL ? `<br><a href="${C.OA_ADD_FRIEND_URL}" style="color:#F3DFA2">友だち追加はこちら</a>` : '');
        return;
      }
    } catch (e) { /* 友だち状態が取れない場合はそのまま試行 */ }
    const btn = $('#btn-send'); btn.disabled = true; msg.textContent = '送信中…';
    try {
      const res = await fetch(C.GAS_URL, {
        method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'upload', env: C.ENV, sessionId: S.sessionId, idToken: liff.getIDToken(), image: S.lastPhoto.split(',')[1] })
      });
      const j = await res.json();
      if (j.ok) { S.lastPhotoUrl = j.imageUrl || null; msg.textContent = T('sendOk'); toast(T('sendOk')); }
      else msg.textContent = '送信できませんでした：' + (j.error || 'unknown');
    } catch (e) { msg.textContent = '通信エラーが発生しました。電波の良い場所で再度お試しください。'; }
    finally { btn.disabled = false; }
  });

  initLiff().then(() => log('open'));
})();
