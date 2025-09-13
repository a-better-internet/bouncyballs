// Particle Clouds — Physics → Tone Mapper (continuity build)
// Adds: trampoline walls on all sides, extended bounciness, chord mapping, harmonic overtones, click+drag
document.addEventListener('DOMContentLoaded', () => {
  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const canvas = $('view');
  const ctx = canvas.getContext('2d', { alpha: true });

  const startBtn = $('startBtn');
  const stopBtn  = $('stopBtn');
  const resetBtn = $('resetBtn');

  const count = $('count'), countVal = $('countVal');
  const gravity = $('gravity'), gravityVal = $('gravityVal');
  const restitution = $('restitution'), restitutionVal = $('restitutionVal');
  const friction = $('friction'), frictionVal = $('frictionVal');
  const radius = $('radius'), radiusVal = $('radiusVal');
  const masterGain = $('masterGain'), masterGainVal = $('masterGainVal');
  const decay = $('decay'), decayVal = $('decayVal');
  const brightness = $('brightness'), brightnessVal = $('brightnessVal');

  // NEW sliders
  const delayMix = $('delayMix'), delayMixVal = $('delayMixVal');
  const reverbMix = $('reverbMix'), reverbMixVal = $('reverbMixVal');
  const harmonicLevel = $('harmonicLevel'), harmonicLevelVal = $('harmonicLevelVal');

  const scaleSel = $('scaleSel');
  const rootSel  = $('rootSel');

  const soundWalls = $('soundWalls');
  const soundBalls = $('soundBalls');
  const antiClash  = $('antiClash');
  const showTrails = $('showTrails');

  const setVal = (el, v) => { el.textContent = typeof v === 'number' ? formatNum(v) : v; };
  const formatNum = (n) => {
    if (Number.isInteger(+n)) return String(n);
    const s = +n;
    return Math.abs(s) >= 1 ? s.toFixed(2) : s.toFixed(3);
  };

  // Reflect initial UI vals
  setVal(countVal, +count.value);
  setVal(gravityVal, +gravity.value);
  setVal(restitutionVal, +restitution.value);
  setVal(frictionVal, +friction.value);
  setVal(radiusVal, +radius.value);
  setVal(masterGainVal, +masterGain.value);
  setVal(decayVal, +decay.value);
  setVal(brightnessVal, +brightness.value);
  setVal(delayMixVal, +delayMix.value);
  setVal(reverbMixVal, +reverbMix.value);
  setVal(harmonicLevelVal, +harmonicLevel.value);

  // ---------- Audio ----------
  let audioCtx = null;
  let master = null;
  let limiter = null;
  let highShelf = null;

  const MAX_VOICES = 16;
  let activeVoices = 0;

  // Chord grouping buffer
  let chordBuffer = [];
  let chordTimer = null;
  const CHORD_WINDOW = 0.05; // 50 ms

  function ensureAudio() {
    if (audioCtx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    audioCtx = new AC({ latencyHint: 'interactive' });

    master = audioCtx.createGain();
    master.gain.value = +masterGain.value;

    const comp = audioCtx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.knee.value = 20;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.15;
    limiter = comp;

    highShelf = audioCtx.createBiquadFilter();
    highShelf.type = 'highshelf';
    highShelf.frequency.value = 1500;
    highShelf.gain.value = (+brightness.value * 12) - 6;

    // --- Stereo delay + lightweight reverb (ping-pong + short ambience) ---
    const delayL = audioCtx.createDelay();
    delayL.delayTime.value = 0.12;
    const delayR = audioCtx.createDelay();
    delayR.delayTime.value = 0.18;
    const fbL = audioCtx.createGain(); fbL.gain.value = 0.25;
    const fbR = audioCtx.createGain(); fbR.gain.value = 0.25;
    const delayMixNode = audioCtx.createGain(); delayMixNode.gain.value = +delayMix.value;

    delayL.connect(fbL).connect(delayR);
    delayR.connect(fbR).connect(delayL);
    delayL.connect(delayMixNode);
    delayR.connect(delayMixNode);

    const reverb = audioCtx.createDelay();
    reverb.delayTime.value = 0.03;
    const reverbFb = audioCtx.createGain(); reverbFb.gain.value = 0.6;
    const reverbMixNode = audioCtx.createGain(); reverbMixNode.gain.value = +reverbMix.value;
    reverb.connect(reverbFb).connect(reverb);

    // expose for live updates
    audioCtx._fx = { delayL, delayR, delayMix: delayMixNode, reverb, reverbMix: reverbMixNode };

    // main path
    master.connect(highShelf).connect(limiter).connect(audioCtx.destination);

    // fx sends from master (subtle global smear)
    master.connect(audioCtx._fx.delayL);
    master.connect(audioCtx._fx.delayR);
    audioCtx._fx.delayMix.connect(audioCtx._fx.reverb);
    audioCtx._fx.reverb.connect(audioCtx._fx.reverbMix).connect(limiter);
  }

  function noteToFreq(noteName) {
    const names = ['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'];
    const m = /^([A-G]#?)(\d)$/.exec(noteName);
    if (!m) return 261.63;
    const note = names.indexOf(m[1]);
    const octave = +m[2];
    const a4 = 440;
    const n = note - 9 + 12 * (octave - 4); // semitone steps from A4
    return a4 * Math.pow(2, n/12);
  }

  function degreesForScale(kind) {
    switch(kind){
      case 'pentatonic': return [0,3,5,7,10];
      case 'minor':     return [0,2,3,5,7,8,10];
      case 'major':     return [0,2,4,5,7,9,11];
      case 'chromatic': default: return [0,1,2,3,4,5,6,7,8,9,10,11];
    }
  }

  function mapSpeedToPitch(speed, minHz, maxHz) {
    const t = Math.min(1, speed / 800);
    const eased = Math.sqrt(t);
    return minHz * Math.pow( maxHz / minHz, eased );
  }

  function pickScaleFreq(baseNote, speed, scaleKind) {
    const baseHz = noteToFreq(baseNote);
    const lo = baseHz / 2;
    const hi = baseHz * 2.5;
    const raw = mapSpeedToPitch(speed, lo, hi);
    const degrees = degreesForScale(scaleKind);
    const semisFromBase = Math.round(12 * Math.log2(raw / baseHz));
    const octave = Math.floor(semisFromBase / 12);
    let degree = ((semisFromBase % 12) + 12) % 12;
    let best = degrees[0], bestDiff = 99;
    for (const d of degrees){
      const diff = Math.abs(d - degree);
      if (diff < bestDiff){ bestDiff = diff; best = d; }
    }
    const snappedSemis = octave * 12 + best;
    return baseHz * Math.pow(2, snappedSemis/12);
  }

  function makeSaturationCurve(amount){
    const n = 2048;
    const curve = new Float32Array(n);
    const k = amount * 2;
    for (let i=0;i<n;i++){
      const x = (i/(n-1))*2 - 1;
      curve[i] = (1+k)*x / (1 + k*Math.abs(x));
    }
    return curve;
  }

  function scheduleChordHit(hit) {
    chordBuffer.push(hit);
    if (!chordTimer) {
      chordTimer = setTimeout(flushChord, CHORD_WINDOW * 1000);
    }
  }
  function flushChord() {
    if (chordBuffer.length === 0) { chordTimer = null; return; }
    const hits = chordBuffer.splice(0);
    for (const h of hits) triggerHitVoice(h, true);
    chordTimer = null;
  }

  function triggerHitVoice({ speed=0, impact=0.5, hue=180 }, chordMode=false) {
    if (!audioCtx) return;
    if (antiClash.checked && activeVoices >= MAX_VOICES) return;

    const now = audioCtx.currentTime;
    const dur = Math.max(0.05, Math.min(+decay.value, 2.0));
    const baseFreq = pickScaleFreq(rootSel.value, speed, scaleSel.value);

    // Root + fifth; optionally add octave
    const freqs = [baseFreq, baseFreq * Math.pow(2, 7/12)];
    if (chordMode) freqs.push(baseFreq * 2);

    // Extra harmonic (octave down) scaled by slider
    const harmLevel = +harmonicLevel.value;
    if (harmLevel > 0) {
      freqs.push({ f: baseFreq / 2, type: 'triangle', gain: harmLevel });
    }

    const amp = audioCtx.createGain();
    const v = Math.min(1, 0.15 + impact);
    amp.gain.setValueAtTime(0, now);
    amp.gain.linearRampToValueAtTime(v, now + 0.002);
    amp.gain.exponentialRampToValueAtTime(0.0008, now + dur);

    const shaper = audioCtx.createWaveShaper();
    shaper.curve = makeSaturationCurve(0.8);

    const pan = audioCtx.createStereoPanner();
    pan.pan.setValueAtTime(((hue % 360)/360)*2 - 1, now);

    freqs.forEach((f) => {
      const freq = (typeof f === 'object') ? f.f : f;
      const type = (typeof f === 'object') ? f.type : 'sine';
      const gain = (typeof f === 'object') ? f.gain : 1.0;

      const osc = audioCtx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);

      const voiceGain = audioCtx.createGain();
      voiceGain.gain.value = gain;

      const bp = audioCtx.createBiquadFilter();
      bp.type = 'bandpass';
      const bpFreq = Math.max(100, Math.min(4000, freq * (0.8 + (+brightness.value)*0.8)));
      bp.frequency.setValueAtTime(bpFreq, now);
      bp.Q.setValueAtTime(5 + (+brightness.value)*10, now);

      osc.connect(bp).connect(voiceGain).connect(shaper).connect(amp);
      osc.start(now);
      osc.stop(now + dur + 0.1);
    });

    // main + sends (also pre-mixed globally in ensureAudio)
    amp.connect(pan);
    pan.connect(master);
    if (audioCtx._fx) {
      pan.connect(audioCtx._fx.delayL);
      pan.connect(audioCtx._fx.delayR);
    }

    activeVoices++;
    amp.gain.setTargetAtTime(0, now + dur, 0.1);
    setTimeout(() => { activeVoices = Math.max(0, activeVoices - 1); }, (dur+0.2)*1000);
  }

  // ---------- Physics ----------
  const RND = (a,b) => a + Math.random()*(b-a);
  const clamp = (x,a,b)=>Math.min(b,Math.max(a,x));

  let world = {
    particles: [],
    gravity: +gravity.value,
    restitution: +restitution.value, // up to 2.0 via UI
    friction: +friction.value
  };

  let running = false;
  let rafId = 0;
  let lastT = 0;
  const FIXED_DT = 1/120;
  let acc = 0;

  // Canvas logical CSS-pixel bounds
  let pxScale = 1;
  let viewW = 0;
  let viewH = 0;

  // --- Energy & corner guardrails ---
  const MAX_SPEED = 900;          // absolute cap on speed magnitude
  const WALL_BOUNCE_CAP = 1.12;   // cap on e*boost so walls don't add infinite energy
  const WALL_TANGENT_DAMP = 0.02; // small damping along the wall surface each hit
  const COLLISION_DAMP = 0.985;   // mild damping after ball-ball impacts
  const CORNER_MIN_SPEED = 240;   // stronger corner escape speed
  const CORNER_PUSH = 3;          // extra positional nudge away from the corner

  function makePalette(n){
    const hues = [];
    const base = Math.floor(Math.random()*360);
    for (let i=0;i<n;i++){
      hues.push((base + i*(360/n)) % 360);
    }
    return hues;
  }

  function initParticles() {
    const N = +count.value;
    const r = +radius.value;
    world.particles = [];
    const colors = makePalette(N);
    for (let i=0;i<N;i++){
      world.particles.push({
        x: RND(r*2, Math.max(r*2, viewW - r*2)),
        y: RND(r*2, Math.max(r*2, viewH - r*2)),
        vx: RND(-220, 220),
        vy: RND(-140, 140),
        r,
        hue: colors[i],
        mass: 1,
        lastHit: -1
      });
    }
  }

  function stepPhysics(dt){
    const g = world.gravity;
    const fr = world.friction;
    const e = world.restitution;
    const ps = world.particles;
    const minKick = 120;      // minimum post-bounce speed
    const boost   = 1.05;     // trampoline factor on all walls

    for (const p of ps){
      // integrate
      p.vy += g * 98 * dt;
      p.vx *= (1 - fr);
      p.vy *= (1 - fr);
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // Speed cap after free integration
      {
        const sp = Math.hypot(p.vx, p.vy);
        if (sp > MAX_SPEED) {
          const k = MAX_SPEED / sp;
          p.vx *= k; p.vy *= k;
        }
      }

      // --- Walls ---
      let wallImpact = 0;
      let hitWall = false;
      let hitX = false, hitY = false;

      if (p.x - p.r < 0) {
        p.x = p.r;
        let vx = Math.abs(p.vx) * e * boost;
        p.vx = vx < minKick ?  minKick : vx;
        wallImpact = Math.max(wallImpact, Math.abs(p.vx));
        hitWall = true; hitX = true;
      } else if (p.x + p.r > viewW) {
        p.x = viewW - p.r;
        let vx = -Math.abs(p.vx) * e * boost;
        p.vx = Math.abs(vx) < minKick ? -minKick : vx;
        wallImpact = Math.max(wallImpact, Math.abs(p.vx));
        hitWall = true; hitX = true;
      }

      if (p.y - p.r < 0) {
        p.y = p.r;
        let vy = Math.abs(p.vy) * e * boost;
        p.vy = vy < minKick ?  minKick : vy;
        wallImpact = Math.max(wallImpact, Math.abs(p.vy));
        hitWall = true; hitY = true;
      } else if (p.y + p.r > viewH) {
        p.y = viewH - p.r;
        let vy = -Math.abs(p.vy) * e * boost;
        p.vy = Math.abs(vy) < minKick ? -minKick : vy;
        wallImpact = Math.max(wallImpact, Math.abs(p.vy));
        hitWall = true; hitY = true;
      }

      // Axis-aware wall response
      if (hitX) {
        const mult = Math.min(e * boost, WALL_BOUNCE_CAP);
        const sgn = Math.sign(p.vx) || 1;
        p.vx = sgn * Math.max(minKick, Math.min(Math.abs(p.vx) * mult, MAX_SPEED));
        p.vy *= (1 - WALL_TANGENT_DAMP);
      }
      if (hitY) {
        const mult = Math.min(e * boost, WALL_BOUNCE_CAP);
        const sgn = Math.sign(p.vy) || 1;
        p.vy = sgn * Math.max(minKick, Math.min(Math.abs(p.vy) * mult, MAX_SPEED));
        p.vx *= (1 - WALL_TANGENT_DAMP);
      }

      // Directional Corner Repulsor
      {
        const nearLeft   = p.x - p.r <= (p.r + 1);
        const nearRight  = p.x + p.r >= viewW - (p.r + 1);
        const nearTop    = p.y - p.r <= (p.r + 1);
        const nearBottom = p.y + p.r >= viewH - (p.r + 1);

        if ((nearLeft || nearRight) && (nearTop || nearBottom)) {
          const cx = nearLeft ? 0 : viewW;
          const cy = nearTop  ? 0 : viewH;
          let dx = p.x - cx;
          let dy = p.y - cy;
          const d = Math.hypot(dx, dy) || 1;
          dx /= d; dy /= d;
          p.x += dx * CORNER_PUSH;
          p.y += dy * CORNER_PUSH;
          const sp = Math.max(CORNER_MIN_SPEED, Math.hypot(p.vx, p.vy));
          p.vx = dx * sp;
          p.vy = dy * sp;
          hitWall = true;
          wallImpact = Math.max(wallImpact, sp);
        }
      }

      // Final safety clamp
      {
        const sp = Math.hypot(p.vx, p.vy);
        if (sp > MAX_SPEED) {
          const k = MAX_SPEED / sp;
          p.vx *= k; p.vy *= k;
        }
      }

      if (hitWall && soundWalls.checked){
        const now = performance.now();
        if (now - p.lastHit > 25){
          const speed = Math.hypot(p.vx, p.vy);
          const intensity = clamp(wallImpact / 180, 0.05, 1.0);
          scheduleChordHit({ speed, impact: intensity, hue: p.hue });
          p.lastHit = now;
        }
      }
    }

    // --- Ball-ball collisions ---
    for (let i=0;i<ps.length;i++){
      for (let j=i+1;j<ps.length;j++){
        const a = ps[i], b = ps[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        const minDist = a.r + b.r;
        if (dist > 0 && dist < minDist){
          const overlap = (minDist - dist);
          const nx = dx / dist, ny = dy / dist;
          a.x -= nx * overlap * 0.5;
          a.y -= ny * overlap * 0.5;
          b.x += nx * overlap * 0.5;
          b.y += ny * overlap * 0.5;

          const rvx = b.vx - a.vx;
          const rvy = b.vy - a.vy;
          const velAlongNormal = rvx*nx + rvy*ny;
          if (velAlongNormal < 0){
            const jImpulse = -(1 + e) * velAlongNormal / (1/a.mass + 1/b.mass);
            const impX = jImpulse * nx;
            const impY = jImpulse * ny;
            a.vx -= impX / a.mass;
            a.vy -= impY / a.mass;
            b.vx += impX / b.mass;
            b.vy += impY / b.mass;

            // Post-impact damping + cap
            a.vx *= COLLISION_DAMP; a.vy *= COLLISION_DAMP;
            b.vx *= COLLISION_DAMP; b.vy *= COLLISION_DAMP;
            let spA = Math.hypot(a.vx, a.vy);
            if (spA > MAX_SPEED) { const k = MAX_SPEED / spA; a.vx *= k; a.vy *= k; }
            let spB = Math.hypot(b.vx, b.vy);
            if (spB > MAX_SPEED) { const k = MAX_SPEED / spB; b.vx *= k; b.vy *= k; }

            if (soundBalls.checked){
              const impact = Math.abs(jImpulse);
              const intensity = clamp(impact / 120, 0.05, 1.0);
              const avgSpeed = (Math.hypot(a.vx,a.vy) + Math.hypot(b.vx,b.vy)) * 0.5;
              const now = performance.now();
              if (now - a.lastHit > 25 && now - b.lastHit > 25){
                scheduleChordHit({ speed: avgSpeed, impact: intensity, hue: (a.hue + b.hue)/2 });
                a.lastHit = b.lastHit = now;
              }
            }
          }
        }
      }
    }
  }

  // ---------- Drawing ----------
  function draw(){
    if (!showTrails.checked){
      ctx.clearRect(0,0,viewW,viewH);
      ctx.fillStyle = 'rgba(12, 20, 31, 0.25)';
      ctx.fillRect(0,0,viewW,viewH);
    } else {
      ctx.fillStyle = 'rgba(12, 20, 31, 0.06)';
      ctx.fillRect(0,0,viewW,viewH);
    }

    for (const p of world.particles){
      ctx.save();
      ctx.translate(p.x, p.y);

      // Base ball shape
      ctx.beginPath();
      ctx.arc(0, 0, p.r, 0, Math.PI*2);
      ctx.closePath();

      // Pick a “skin type” deterministically from hue
      const skinType = Math.floor((p.hue * 13) % 5);

      switch(skinType){
        case 0: { // Polka dots
          ctx.fillStyle = `hsl(${p.hue}, 80%, 55%)`;
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.8)';
          for(let i=0;i<6;i++){
            const ang = (i/6)*Math.PI*2;
            const dx = Math.cos(ang)*p.r*0.5;
            const dy = Math.sin(ang)*p.r*0.5;
            ctx.beginPath();
            ctx.arc(dx, dy, p.r*0.2, 0, Math.PI*2);
            ctx.fill();
          }
          break;
        }
        case 1: { // Stripes
          const grad = ctx.createLinearGradient(-p.r,0,p.r,0);
          grad.addColorStop(0, `hsl(${p.hue},80%,50%)`);
          grad.addColorStop(0.5, '#fff');
          grad.addColorStop(1, `hsl(${(p.hue+180)%360},80%,50%)`);
          ctx.fillStyle = grad;
          ctx.fill();
          break;
        }
        case 2: { // Smiley face
          ctx.fillStyle = `hsl(${p.hue}, 80%, 60%)`;
          ctx.fill();
          ctx.strokeStyle = '#000';
          ctx.lineWidth = 2;
          // Eyes
          ctx.beginPath();
          ctx.arc(-p.r*0.35, -p.r*0.2, p.r*0.15, 0, Math.PI*2);
          ctx.arc( p.r*0.35, -p.r*0.2, p.r*0.15, 0, Math.PI*2);
          ctx.fillStyle = '#000';
          ctx.fill();
          // Smile
          ctx.beginPath();
          ctx.arc(0,0,p.r*0.6,0.15*Math.PI,0.85*Math.PI);
          ctx.stroke();
          break;
        }
        case 3: { // Soccer ball
          ctx.fillStyle = '#fff';
          ctx.fill();
          ctx.strokeStyle = '#000';
          ctx.lineWidth = 2;
          ctx.stroke();
          for(let i=0;i<5;i++){
            const ang = (i/5)*Math.PI*2;
            const dx = Math.cos(ang)*p.r*0.5;
            const dy = Math.sin(ang)*p.r*0.5;
            ctx.beginPath();
            ctx.arc(dx, dy, p.r*0.25, 0, Math.PI*2);
            ctx.fillStyle = '#000';
            ctx.fill();
          }
          break;
        }
        case 4: { // Glitter
          const grad = ctx.createRadialGradient(0,0,p.r*0.2,0,0,p.r);
          grad.addColorStop(0, `hsla(${p.hue},90%,70%,1)`);
          grad.addColorStop(1, `hsla(${p.hue},90%,30%,1)`);
          ctx.fillStyle = grad;
          ctx.fill();
          ctx.fillStyle = '#fff';
          for(let i=0;i<3;i++){
            const dx = (Math.random()-0.5)*p.r;
            const dy = (Math.random()-0.5)*p.r;
            ctx.fillRect(dx,dy,2,2);
          }
          break;
        }
      }

      ctx.restore();
    }
  }

  // ---------- Loop ----------
  function loop(t){
    if (!running){ return; }
    const now = t * 0.001;
    if (!lastT) lastT = now;
    let dt = now - lastT;
    lastT = now;

    dt = Math.min(dt, 0.05);
    acc += dt;
    while (acc >= FIXED_DT){
      stepPhysics(FIXED_DT);
      acc -= FIXED_DT;
    }

    draw();
    rafId = requestAnimationFrame(loop);
  }

  // ---------- UI handlers ----------
  function updateWorldFromUI(){
    world.gravity = +gravity.value;
    setVal(gravityVal, world.gravity);

    world.restitution = +restitution.value;
    setVal(restitutionVal, world.restitution);

    world.particles.forEach(p => { p.r = +radius.value; });
    setVal(radiusVal, +radius.value);

    world.friction = +friction.value;
    setVal(frictionVal, world.friction);

    if (master) {
      master.gain.value = +masterGain.value;
      highShelf.gain.value = (+brightness.value * 12) - 6;

      if (audioCtx._fx) {
        audioCtx._fx.delayMix.gain.value = +delayMix.value;
        audioCtx._fx.reverbMix.gain.value = +reverbMix.value;
      }
    }
    setVal(masterGainVal, +masterGain.value);
    setVal(brightnessVal, +brightness.value);
    setVal(decayVal, +decay.value);
    setVal(delayMixVal, +delayMix.value);
    setVal(reverbMixVal, +reverbMix.value);
    setVal(harmonicLevelVal, +harmonicLevel.value);
  }

  count.addEventListener('input', () => {
    setVal(countVal, +count.value);
    initParticles();
    draw();
  });
  gravity.addEventListener('input', updateWorldFromUI);
  restitution.addEventListener('input', updateWorldFromUI);
  friction.addEventListener('input', updateWorldFromUI);
  radius.addEventListener('input', updateWorldFromUI);
  masterGain.addEventListener('input', updateWorldFromUI);
  decay.addEventListener('input', updateWorldFromUI);
  brightness.addEventListener('input', updateWorldFromUI);
  delayMix.addEventListener('input', updateWorldFromUI);
  reverbMix.addEventListener('input', updateWorldFromUI);
  harmonicLevel.addEventListener('input', updateWorldFromUI);
  scaleSel.addEventListener('change', updateWorldFromUI);
  rootSel.addEventListener('change', updateWorldFromUI);
  soundWalls.addEventListener('change', ()=>{});
  soundBalls.addEventListener('change', ()=>{});
  antiClash.addEventListener('change', ()=>{});
  showTrails.addEventListener('change', ()=>{});

  startBtn.addEventListener('click', async () => {
    ensureAudio();
    try { await audioCtx.resume(); } catch(_) {}
    if (!running){
      running = true;
      lastT = 0; acc = 0;
      rafId = requestAnimationFrame(loop);
    }
  });

  stopBtn.addEventListener('click', async () => {
    running = false;
    if (rafId) cancelAnimationFrame(rafId);
    if (audioCtx && audioCtx.state !== 'suspended'){
      try { await audioCtx.suspend(); } catch(_) {}
    }
  });

  resetBtn.addEventListener('click', () => {
    initParticles();
    draw();
  });

  // ---------- Canvas sizing ----------
  function resizeCanvas(){
    const rect = canvas.getBoundingClientRect();
    pxScale = Math.min(window.devicePixelRatio || 1, 2);
    viewW = Math.max(1, rect.width);
    viewH = Math.max(1, rect.height);

    canvas.width  = Math.floor(viewW * pxScale);
    canvas.height = Math.floor(viewH * pxScale);
    ctx.setTransform(pxScale,0,0,pxScale,0,0);

    if (world.particles.length){
      for (const p of world.particles){
        p.x = clamp(p.x, p.r, Math.max(p.r, viewW - p.r));
        p.y = clamp(p.y, p.r, Math.max(p.r, viewH - p.r));
      }
    }
    draw();
  }
  const ro = new ResizeObserver(() => { resizeCanvas(); });
  ro.observe(canvas);

  // ---------- Drag ----------
  let dragging = null;
  let dragOffsetX = 0, dragOffsetY = 0;

  canvas.addEventListener('mousedown', (e) => {
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    for (let i = world.particles.length - 1; i >= 0; i--){
      const p = world.particles[i];
      const dx = mx - p.x, dy = my - p.y;
      if (Math.hypot(dx, dy) <= p.r){
        dragging = p;
        dragOffsetX = dx;
        dragOffsetY = dy;
        p.vx = 0; p.vy = 0;
        break;
      }
    }
  });

  canvas.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    dragging.x = clamp(mx - dragOffsetX, dragging.r, viewW - dragging.r);
    dragging.y = clamp(my - dragOffsetY, dragging.r, viewH - dragging.r);
  });

  canvas.addEventListener('mouseup', () => { dragging = null; });
  canvas.addEventListener('mouseleave', () => { dragging = null; });

  // ---------- Init / Safety ----------
  resizeCanvas();
  initParticles();
  updateWorldFromUI();

  document.addEventListener('visibilitychange', async () => {
    if (document.hidden && audioCtx && audioCtx.state !== 'suspended'){
      try { await audioCtx.suspend(); } catch(_) {}
    }
  });
});