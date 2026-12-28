// js/audio.js
// Procedural WebAudio ASMR Sound Synthesizer & Tactile Haptics Engine
// Synthesizes crisp wax/shell cracking, wet gooey slime kneading, fibrous peel tearing, and pressure bursts.

(function (global) {
  'use strict';

  class ASMRSoundEngine {
    constructor() {
      this.ctx = null;
      this.soundEnabled = true;
      this.vibrateEnabled = true;
      this.noiseBuffer = null;
      this.squishNode = null;
      this.squishGain = null;
      this.squishFilter = null;
      this.pressureOsc = null;
      this.pressureGain = null;
      this.lastCrackTime = 0;
      this.lastBubbleTime = 0;
      this.lastTearTime = 0;
      this.lastVibrateTime = 0;
    }

    init() {
      if (this.ctx) {
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        return;
      }
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      // Pre-generate 2 seconds of white/pink hybrid noise buffer
      const sr = this.ctx.sampleRate;
      const len = sr * 2;
      this.noiseBuffer = this.ctx.createBuffer(1, len, sr);
      const out = this.noiseBuffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.099046;
        b1 = 0.96300 * b1 + white * 0.2965164;
        b2 = 0.57000 * b2 + white * 1.0526913;
        out[i] = clampSample((b0 + b1 + b2 + white * 0.35) * 0.22);
      }

      this._setupContinuousSquish();
    }

    _setupContinuousSquish() {
      if (!this.ctx || !this.noiseBuffer) return;
      const src = this.ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      src.loop = true;

      const filter = this.ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = 520;
      filter.Q.value = 2.4;

      const gain = this.ctx.createGain();
      gain.gain.value = 0.0;

      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.ctx.destination);
      src.start();

      this.squishNode = src;
      this.squishFilter = filter;
      this.squishGain = gain;
    }

    vibrate(pattern) {
      if (!this.vibrateEnabled) return;
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
      const now = performance.now();
      if (now - this.lastVibrateTime < 28) return;
      this.lastVibrateTime = now;
      if (navigator.vibrate) {
        try {
          navigator.vibrate(pattern);
        } catch (_) {}
      }
    }

    // Bouncy juicy popping-boba / crystal gummy candy pop ("啵噗~!")
    playGummyPop(pitch = 1.0) {
      this.init();
      this.vibrate([14, 10, 8]);
      if (!this.soundEnabled || !this.ctx) return;

      const t0 = this.ctx.currentTime;

      // 1) Classic juicy water-drop / boba upward pitch chirp ("啵!")
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      const f0 = 260 * pitch;
      const f1 = 920 * pitch;
      osc.frequency.setValueAtTime(f0, t0);
      osc.frequency.exponentialRampToValueAtTime(f1, t0 + 0.048);

      const og = this.ctx.createGain();
      og.gain.setValueAtTime(0.001, t0);
      og.gain.exponentialRampToValueAtTime(0.34, t0 + 0.008);
      og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.062);

      osc.connect(og);
      og.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.068);

      // 2) Elastic jelly thump undertone
      const sub = this.ctx.createOscillator();
      sub.type = 'triangle';
      sub.frequency.setValueAtTime(175 * pitch, t0);
      sub.frequency.exponentialRampToValueAtTime(68 * pitch, t0 + 0.075);

      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.22, t0);
      sg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.08);
      sub.connect(sg);
      sg.connect(this.ctx.destination);
      sub.start(t0);
      sub.stop(t0 + 0.085);

      // 3) Wet juicy syrup squirt transient
      const splash = this.ctx.createBufferSource();
      splash.buffer = this.noiseBuffer;
      const bp = this.ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.setValueAtTime(1850 * pitch, t0);
      bp.Q.value = 2.2;

      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t0 + 0.005);
      ng.gain.exponentialRampToValueAtTime(0.20, t0 + 0.015);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.085);

      splash.connect(bp);
      bp.connect(ng);
      ng.connect(this.ctx.destination);
      splash.start(t0 + 0.005, Math.random() * 1.3, 0.09);
    }

    // Cellophane / cling-wrap crinkle & pop ("保鲜膜窸窣+噗嗤声")
    playFilmCrinkle(intensity = 0.7) {
      this.init();
      const nowPerf = performance.now();
      if (nowPerf - this.lastCrackTime < 26) return;
      this.lastCrackTime = nowPerf;

      this.vibrate(Math.round(7 + intensity * 11));
      if (!this.soundEnabled || !this.ctx) return;

      const t0 = this.ctx.currentTime;
      const bursts = 3 + Math.floor(Math.random() * 2);
      for (let i = 0; i < bursts; i++) {
        const dt = i * (0.009 + Math.random() * 0.015);
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;

        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(4200 + Math.random() * 3200, t0 + dt);

        const pk = this.ctx.createBiquadFilter();
        pk.type = 'peaking';
        pk.frequency.setValueAtTime(5800 + Math.random() * 2600, t0 + dt);
        pk.Q.value = 4.0;
        pk.gain.value = 8;

        const g = this.ctx.createGain();
        const peak = Math.min(0.28, (0.10 + intensity * 0.16) * (1 - i * 0.15));
        g.gain.setValueAtTime(0.0001, t0 + dt);
        g.gain.exponentialRampToValueAtTime(Math.max(0.002, peak), t0 + dt + 0.0015);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.016 + Math.random() * 0.012);

        src.connect(hp);
        hp.connect(pk);
        pk.connect(g);
        g.connect(this.ctx.destination);
        src.start(t0 + dt, Math.random() * 1.5, 0.035);
      }
    }

    // Crisp brittle wax/eggshell fracture ("咔嚓!")
    playCrack(intensity = 0.7) {
      this.init();
      const nowPerf = performance.now();
      if (nowPerf - this.lastCrackTime < 22) return;
      this.lastCrackTime = nowPerf;

      this.vibrate(Math.round(8 + intensity * 14));
      if (!this.soundEnabled || !this.ctx) return;

      const t0 = this.ctx.currentTime;
      const subClicks = intensity > 0.65 ? 3 : 2;

      for (let i = 0; i < subClicks; i++) {
        const dt = i === 0 ? 0 : (0.008 + Math.random() * 0.026) * i;
        const amp = (i === 0 ? 1 : 0.45 + Math.random() * 0.35) * clampSample(intensity);

        // 1) High-passed brittle snap transient
        const noise = this.ctx.createBufferSource();
        noise.buffer = this.noiseBuffer;
        const offset = Math.random() * 1.5;

        const hp = this.ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(2400 + Math.random() * 2400, t0 + dt);

        const bp = this.ctx.createBiquadFilter();
        bp.type = 'peaking';
        bp.frequency.setValueAtTime(3800 + Math.random() * 2200, t0 + dt);
        bp.Q.value = 3.2;
        bp.gain.value = 7;

        const g = this.ctx.createGain();
        const peak = Math.min(0.42, 0.16 + amp * 0.24);
        g.gain.setValueAtTime(0.0001, t0 + dt);
        g.gain.exponentialRampToValueAtTime(peak, t0 + dt + 0.0018);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.022 + Math.random() * 0.016);

        noise.connect(hp);
        hp.connect(bp);
        bp.connect(g);
        g.connect(this.ctx.destination);

        noise.start(t0 + dt, offset, 0.05);

        // 2) Short woody/ceramic shell resonance ping
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        const baseFreq = 1350 + Math.random() * 1150;
        osc.frequency.setValueAtTime(baseFreq, t0 + dt);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.48, t0 + dt + 0.016);

        const og = this.ctx.createGain();
        og.gain.setValueAtTime(peak * 0.35, t0 + dt);
        og.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.017);

        osc.connect(og);
        og.connect(this.ctx.destination);
        osc.start(t0 + dt);
        osc.stop(t0 + dt + 0.02);
      }
    }

    // Wet slime / gooey marshmallow kneading ASMR ("咕啾~")
    updateSquish(speedNorm, wetness = 0.7) {
      if (!this.ctx || !this.squishGain) return;
      const t = this.ctx.currentTime;
      if (!this.soundEnabled || speedNorm <= 0.01) {
        this.squishGain.gain.setTargetAtTime(0.0, t, 0.04);
        return;
      }

      const targetGain = Math.min(0.16, speedNorm * (0.06 + wetness * 0.09));
      const targetFreq = 320 + speedNorm * (680 + wetness * 520);
      this.squishGain.gain.setTargetAtTime(targetGain, t, 0.03);
      this.squishFilter.frequency.setTargetAtTime(targetFreq, t, 0.04);

      // Stochastic micro slime bubble pops while kneading!
      const nowPerf = performance.now();
      if (speedNorm > 0.22 && nowPerf - this.lastBubbleTime > (75 - wetness * 35) && Math.random() < 0.48) {
        this.lastBubbleTime = nowPerf;
        this._playWetBubble(0.25 + speedNorm * 0.55, wetness);
      }
    }

    _playWetBubble(amp, wetness) {
      if (!this.soundEnabled || !this.ctx) return;
      const t0 = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      const fStart = 240 + Math.random() * 380;
      const fEnd = fStart * (1.7 + wetness * 0.9);
      osc.frequency.setValueAtTime(fStart, t0);
      osc.frequency.exponentialRampToValueAtTime(fEnd, t0 + 0.032);

      const g = this.ctx.createGain();
      const vol = Math.min(0.14, amp * 0.11);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(vol, t0 + 0.005);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.036);

      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.04);
    }

    // Fibrous citrus rind tearing ("嘶啦~" peel separation)
    playPeelGrain(intensity = 0.6, completeRip = false) {
      this.init();
      const nowPerf = performance.now();
      if (!completeRip && nowPerf - this.lastTearTime < 34) return;
      this.lastTearTime = nowPerf;

      if (completeRip) {
        this.vibrate([12, 18, 16]);
      } else {
        this.vibrate(7);
      }

      if (!this.soundEnabled || !this.ctx) return;
      const t0 = this.ctx.currentTime;
      const grains = completeRip ? 5 : 2;

      for (let i = 0; i < grains; i++) {
        const dt = i * (0.014 + Math.random() * 0.012);
        const src = this.ctx.createBufferSource();
        src.buffer = this.noiseBuffer;

        const bp = this.ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1400 + Math.random() * 1400, t0 + dt);
        bp.Q.value = 1.8;

        const g = this.ctx.createGain();
        const peak = (completeRip ? 0.18 : 0.09) * clampSample(intensity);
        g.gain.setValueAtTime(0.0001, t0 + dt);
        g.gain.exponentialRampToValueAtTime(Math.max(0.002, peak), t0 + dt + 0.004);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dt + 0.028);

        src.connect(bp);
        bp.connect(g);
        g.connect(this.ctx.destination);
        src.start(t0 + dt, Math.random() * 1.4, 0.04);
      }
    }

    // Rising tension hum while holding burst ball
    updateBurstPressure(pressure01) {
      this.init();
      if (!this.ctx) return;
      if (pressure01 <= 0.02 || !this.soundEnabled) {
        if (this.pressureGain) {
          this.pressureGain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.04);
        }
        return;
      }

      if (!this.pressureOsc) {
        this.pressureOsc = this.ctx.createOscillator();
        this.pressureOsc.type = 'sine';
        this.pressureGain = this.ctx.createGain();
        this.pressureGain.gain.value = 0.0001;
        this.pressureOsc.connect(this.pressureGain);
        this.pressureGain.connect(this.ctx.destination);
        this.pressureOsc.start();
      }

      const t = this.ctx.currentTime;
      this.pressureOsc.frequency.setTargetAtTime(85 + pressure01 * 175, t, 0.03);
      this.pressureGain.gain.setTargetAtTime(0.02 + pressure01 * 0.08, t, 0.03);
      if (pressure01 > 0.35 && Math.random() < 0.3) {
        this.vibrate(Math.round(6 + pressure01 * 12));
      }
    }

    // Explosive juicy burst ("嘭—噗滋！！")
    playBurst() {
      this.init();
      this.updateBurstPressure(0);
      this.vibrate([28, 20, 45]);
      if (!this.soundEnabled || !this.ctx) return;

      const t0 = this.ctx.currentTime;

      // 1) Deep membrane pop thump
      const sub = this.ctx.createOscillator();
      sub.type = 'sine';
      sub.frequency.setValueAtTime(210, t0);
      sub.frequency.exponentialRampToValueAtTime(42, t0 + 0.14);

      const sg = this.ctx.createGain();
      sg.gain.setValueAtTime(0.45, t0);
      sg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.16);
      sub.connect(sg);
      sg.connect(this.ctx.destination);
      sub.start(t0);
      sub.stop(t0 + 0.17);

      // 2) Wet splatter splash
      const splash = this.ctx.createBufferSource();
      splash.buffer = this.noiseBuffer;
      const lp = this.ctx.createBiquadFilter();
      lp.type = 'bandpass';
      lp.frequency.setValueAtTime(1600, t0);
      lp.frequency.exponentialRampToValueAtTime(480, t0 + 0.22);
      lp.Q.value = 1.2;

      const ng = this.ctx.createGain();
      ng.gain.setValueAtTime(0.001, t0);
      ng.gain.exponentialRampToValueAtTime(0.36, t0 + 0.012);
      ng.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.25);

      splash.connect(lp);
      lp.connect(ng);
      ng.connect(this.ctx.destination);
      splash.start(t0, Math.random() * 1.2, 0.28);

      // 3) Cascade of crispy shell cracks + wet bubbles
      for (let i = 0; i < 4; i++) {
        setTimeout(() => {
          this.lastCrackTime = 0;
          this.playCrack(0.75);
          this._playWetBubble(0.85, 0.9);
        }, i * 32);
      }
    }

    // Soft bouncy thud onto parchment paper when spawning a new toy
    playSpawn() {
      this.init();
      this.vibrate(12);
      if (!this.soundEnabled || !this.ctx) return;

      const t0 = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(155, t0);
      osc.frequency.exponentialRampToValueAtTime(72, t0 + 0.085);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.18, t0);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.095);
      osc.connect(g);
      g.connect(this.ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.1);

      // Subtle parchment paper crinkle
      const paper = this.ctx.createBufferSource();
      paper.buffer = this.noiseBuffer;
      const hp = this.ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 2800;
      const pg = this.ctx.createGain();
      pg.gain.setValueAtTime(0.045, t0 + 0.01);
      pg.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.075);
      paper.connect(hp);
      hp.connect(pg);
      pg.connect(this.ctx.destination);
      paper.start(t0 + 0.01, 0.2, 0.08);
    }
  }

  function clampSample(v) {
    return v < -1 ? -1 : v > 1 ? 1 : v;
  }

  global.ASMRAudio = new ASMRSoundEngine();
})(window);
