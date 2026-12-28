// js/textures.js
// High-definition 3D Heightfield + Subsurface Scattering PBR Texture Synthesizer
// Generates photorealistic outer shells, peel undersides, and flowing inner cores.

(function (global) {
  'use strict';

  // --- Fast Deterministic Noise Primitives ---
  const PERM = new Uint8Array(512);
  (function initPerm() {
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    let seed = 133742;
    for (let i = 255; i > 0; i--) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const j = seed % (i + 1);
      const tmp = p[i];
      p[i] = p[j];
      p[j] = tmp;
    }
    for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
  })();

  function fade(t) {
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(e0, e1, x) {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smin(a, b, k) {
    const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1);
    return lerp(b, a, h) - k * h * (1 - h);
  }

  function smax(a, b, k) {
    return -smin(-a, -b, k);
  }

  function grad2(hash, x, y) {
    switch (hash & 7) {
      case 0: return x + y;
      case 1: return -x + y;
      case 2: return x - y;
      case 3: return -x - y;
      case 4: return x * 1.4142;
      case 5: return -x * 1.4142;
      case 6: return y * 1.4142;
      default: return -y * 1.4142;
    }
  }

  function noise2D(x, y) {
    const X = Math.floor(x) & 255;
    const Y = Math.floor(y) & 255;
    const xf = x - Math.floor(x);
    const yf = y - Math.floor(y);
    const u = fade(xf);
    const v = fade(yf);
    const aa = PERM[PERM[X] + Y];
    const ab = PERM[PERM[X] + Y + 1];
    const ba = PERM[PERM[X + 1] + Y];
    const bb = PERM[PERM[X + 1] + Y + 1];
    const x1 = lerp(grad2(aa, xf, yf), grad2(ba, xf - 1, yf), u);
    const x2 = lerp(grad2(ab, xf, yf - 1), grad2(bb, xf - 1, yf - 1), u);
    return lerp(x1, x2, v) * 0.7;
  }

  function fbm(x, y, octaves = 4) {
    let sum = 0;
    let amp = 0.5;
    let freq = 1;
    for (let i = 0; i < octaves; i++) {
      sum += amp * noise2D(x * freq, y * freq);
      freq *= 2.03;
      amp *= 0.5;
    }
    return sum;
  }

  // Cellular Worley noise: returns [F1, F2 - F1]
  function worley2D(x, y) {
    const xi = Math.floor(x);
    const yi = Math.floor(y);
    let f1 = 999;
    let f2 = 999;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = xi + dx;
        const cy = yi + dy;
        const h1 = PERM[(PERM[cx & 255] + (cy & 255)) & 511];
        const h2 = PERM[(h1 + 73) & 511];
        const px = cx + h1 / 255;
        const py = cy + h2 / 255;
        const distSq = (px - x) * (px - x) + (py - y) * (py - y);
        if (distSq < f1) {
          f2 = f1;
          f1 = distSq;
        } else if (distSq < f2) {
          f2 = distSq;
        }
      }
    }
    const d1 = Math.sqrt(f1);
    const d2 = Math.sqrt(f2);
    return [d1, d2 - d1];
  }

  // Curved 4-pane studio window reflection for glossy resin toys (like 星空球)
  function studioWindowReflection(rx, ry, rz) {
    if (rz <= 0) return 0;
    // Window positioned upper-left
    const wx = (rx + 0.36) * 2.55;
    const wy = (ry + 0.38) * 2.55;
    // Slight spherical curve distortion
    const ax = Math.abs(wx);
    const ay = Math.abs(wy);
    if (ax > 0.95 || ay > 0.95) return 0;
    const outerFade = (1 - smoothstep(0.75, 0.95, ax)) * (1 - smoothstep(0.75, 0.95, ay));
    // Cross muntin bars of the 4-pane window
    const barX = smoothstep(0.035, 0.085, ax);
    const barY = smoothstep(0.035, 0.085, ay);
    return outerFade * barX * barY;
  }

  // --- Core 3D Heightmap PBR Renderer ---
  // shapeFn(u, v) returns { alpha, height, bump, r, g, b, roughness, sss, sssR, sssG, sssB, windowGloss, rimBoost }
  function renderPBRSurface(size, shapeFn) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(size, size);
    const data = img.data;

    const N = size * size;
    const totalH = new Float32Array(N);
    const alphaArr = new Float32Array(N);
    const rArr = new Float32Array(N);
    const gArr = new Float32Array(N);
    const bArr = new Float32Array(N);
    const roughArr = new Float32Array(N);
    const sssArr = new Float32Array(N);
    const srArr = new Float32Array(N);
    const sgArr = new Float32Array(N);
    const sbArr = new Float32Array(N);
    const winArr = new Float32Array(N);

    const inv = 2 / size;
    for (let y = 0; y < size; y++) {
      const v = (y + 0.5) * inv - 1;
      for (let x = 0; x < size; x++) {
        const u = (x + 0.5) * inv - 1;
        const idx = y * size + x;
        const p = shapeFn(u, v);
        if (!p || p.alpha <= 0.001) {
          alphaArr[idx] = 0;
          totalH[idx] = 0;
          continue;
        }
        alphaArr[idx] = clamp(p.alpha, 0, 1);
        totalH[idx] = p.height + (p.bump || 0);
        rArr[idx] = p.r;
        gArr[idx] = p.g;
        bArr[idx] = p.b;
        roughArr[idx] = p.roughness !== undefined ? p.roughness : 0.45;
        sssArr[idx] = p.sss !== undefined ? p.sss : 0.35;
        srArr[idx] = p.sssR !== undefined ? p.sssR : p.r;
        sgArr[idx] = p.sssG !== undefined ? p.sssG : p.g;
        sbArr[idx] = p.sssB !== undefined ? p.sssB : p.b;
        winArr[idx] = p.windowGloss || 0;
      }
    }

    // Light vectors
    const l1x = -0.38, l1y = -0.46, l1z = 0.802; // Studio softbox upper-left
    const l2x = 0.34, l2y = 0.48, l2z = 0.808;   // Warm parchment paper bounce lower-right
    const step = 2 / size;

    for (let y = 0; y < size; y++) {
      const ym = y > 0 ? y - 1 : y;
      const yp = y < size - 1 ? y + 1 : y;
      for (let x = 0; x < size; x++) {
        const idx = y * size + x;
        const a = alphaArr[idx];
        if (a <= 0.001) continue;

        const xm = x > 0 ? x - 1 : x;
        const xp = x < size - 1 ? x + 1 : x;

        const hL = alphaArr[y * size + xm] > 0.01 ? totalH[y * size + xm] : totalH[idx];
        const hR = alphaArr[y * size + xp] > 0.01 ? totalH[y * size + xp] : totalH[idx];
        const hU = alphaArr[ym * size + x] > 0.01 ? totalH[ym * size + x] : totalH[idx];
        const hD = alphaArr[yp * size + x] > 0.01 ? totalH[yp * size + x] : totalH[idx];

        const dhdx = (hR - hL) / (2 * step);
        const dhdy = (hD - hU) / (2 * step);

        let nx = -dhdx;
        let ny = -dhdy;
        let nz = 1.0;
        const invLen = 1 / Math.hypot(nx, ny, nz);
        nx *= invLen;
        ny *= invLen;
        nz *= invLen;

        // Diffuse + Subsurface wrap lighting
        const sss = sssArr[idx];
        const ndl1 = nx * l1x + ny * l1y + nz * l1z;
        const wrap1 = clamp((ndl1 + sss) / (1 + sss), 0, 1);
        const diff1 = clamp(ndl1, 0, 1);

        const ndl2 = nx * l2x + ny * l2y + nz * l2z;
        const bounce = clamp((ndl2 + 0.3) / 1.3, 0, 1) * 0.24;

        // Ambient occlusion near steep silhouette edges
        const ao = 0.72 + 0.28 * clamp(nz, 0, 1);

        // Specular (Blinn-Phong tuned by roughness)
        const rough = roughArr[idx];
        const shininess = lerp(160, 10, rough);
        const specStrength = lerp(0.75, 0.05, rough);
        // Half vector for L1 + V(0,0,1)
        const hx = l1x, hy = l1y, hz = l1z + 1.0;
        const hLen = 1 / Math.hypot(hx, hy, hz);
        const ndh = clamp((nx * hx + ny * hy + nz * hz) * hLen, 0, 1);
        const spec = Math.pow(ndh, shininess) * specStrength;

        // Reflection vector R = 2*(N.V)*N - V for V=(0,0,1) => (2*nz*nx, 2*nz*ny, 2*nz*nz - 1)
        let winRefl = 0;
        if (winArr[idx] > 0.001) {
          const rx = 2 * nz * nx;
          const ry = 2 * nz * ny;
          const rz = 2 * nz * nz - 1;
          winRefl = studioWindowReflection(rx, ry, rz) * winArr[idx];
        }

        // Soft waxy Fresnel rim glow
        const fresnel = Math.pow(1 - clamp(nz, 0, 1), 2.6) * (0.14 + sss * 0.22);

        // Combine Base Albedo + SSS Warm Shift + Specular
        const baseR = rArr[idx];
        const baseG = gArr[idx];
        const baseB = bArr[idx];

        const sssGlow = clamp(wrap1 - diff1 * 0.65, 0, 1) * sss;
        const lit = (0.30 + 0.72 * wrap1 + bounce) * ao;

        let outR = baseR * lit + srArr[idx] * sssGlow * 0.55 + (spec + winRefl + fresnel) * 255;
        let outG = baseG * lit + sgArr[idx] * sssGlow * 0.55 + (spec + winRefl * 0.99 + fresnel * 0.98) * 255;
        let outB = baseB * lit + sbArr[idx] * sssGlow * 0.55 + (spec * 0.98 + winRefl + fresnel * 0.96) * 255;

        const pIdx = idx * 4;
        data[pIdx] = clamp(Math.round(outR), 0, 255);
        data[pIdx + 1] = clamp(Math.round(outG), 0, 255);
        data[pIdx + 2] = clamp(Math.round(outB), 0, 255);
        data[pIdx + 3] = clamp(Math.round(a * 255), 0, 255);
      }
    }

    ctx.putImageData(img, 0, 0);
    return { canvas, alphaArr, heightArr: totalH, size };
  }

  // =========================================================================
  // 0. 修勾双子蛋 (Uploaded Photo: Puppy-Sticker Cling-Wrapped Twin Squishy Eggs)
  // =========================================================================
  const EXTERNAL_IMAGES = {};

  function preloadExternalAssets() {
    const manifest = [
      { key: 'puppy_twins', src: 'assets/puppy_twins.png' },
      { key: 'jelly_puppies', src: 'assets/jelly_puppies.png' }
    ];
    return Promise.all(manifest.map((item) => new Promise((resolve) => {
      if (EXTERNAL_IMAGES[item.key]) {
        resolve();
        return;
      }
      const img = new Image();
      img.onload = () => {
        EXTERNAL_IMAGES[item.key] = img;
        resolve();
      };
      img.onerror = () => resolve();
      img.src = item.src;
    })));
  }

  function buildPuppyTwins(size) {
    const img = EXTERNAL_IMAGES.puppy_twins;
    const outerCanvas = document.createElement('canvas');
    outerCanvas.width = size;
    outerCanvas.height = size;
    const octx = outerCanvas.getContext('2d');

    if (img) {
      octx.drawImage(img, 0, 0, size, size);
    }

    const imgData = octx.getImageData(0, 0, size, size).data;
    const alphaArr = new Float32Array(size * size);
    for (let i = 0; i < size * size; i++) {
      alphaArr[i] = imgData[i * 4 + 3] / 255;
    }

    const outer = { canvas: outerCanvas, alphaArr, size };

    // Inner Core: Twin creamy peach & strawberry milk puddings wrapping TWO golden molten yolks!
    const inner = renderPBRSurface(size, (u, v) => {
      const px = clamp(Math.floor(((u + 1) * 0.5) * size), 0, size - 1);
      const py = clamp(Math.floor(((v + 1) * 0.5) * size), 0, size - 1);
      const aa = alphaArr[py * size + px];
      if (aa <= 0.005) return null;

      // Left yolk centered around (-0.36, 0.01), Right yolk centered around (+0.36, 0.01)
      const nWarp = fbm(u * 6.5 + 4, v * 6.5 - 2, 3) * 0.11;
      const dYolkL = Math.hypot((u + 0.36) / 0.23, (v - 0.01) / 0.25) + nWarp;
      const dYolkR = Math.hypot((u - 0.36) / 0.23, (v - 0.01) / 0.25) - nWarp;

      const yolkL = 1 - smoothstep(0.72, 1.02, dYolkL);
      const yolkR = 1 - smoothstep(0.72, 1.02, dYolkR);
      const yolkMask = clamp(yolkL + yolkR, 0, 1);

      const grain = fbm(u * 32, v * 32, 3);
      const [oilDist] = worley2D(u * 22 + 3, v * 22 + 8);
      const oilDrop = smoothstep(0.22, 0.03, oilDist) * yolkMask;

      // Silky peach cream on left <-> pastel pink cream on right
      const sideMix = smoothstep(-0.18, 0.18, u + nWarp * 0.4);
      const creamR = lerp(251, 249, sideMix) + grain * 5;
      const creamG = lerp(225, 208, sideMix) + grain * 5;
      const creamB = lerp(210, 216, sideMix) + grain * 5;

      // Rich golden-orange molten custard yolks
      const yR = 250 + grain * 12;
      const yG = lerp(124, 146, sideMix) + grain * 24 - oilDrop * 18;
      const yB = 22 + grain * 10;

      // Subtle 3D twin-dome height profile
      const domeL = clamp(1 - Math.hypot((u + 0.36) / 0.42, v / 0.50) ** 2, 0, 1);
      const domeR = clamp(1 - Math.hypot((u - 0.36) / 0.42, v / 0.50) ** 2, 0, 1);
      const h = Math.sqrt(Math.max(domeL, domeR * 0.99, aa * 0.25)) * 0.56 + yolkMask * 0.06;

      return {
        alpha: aa,
        height: h,
        bump: yolkMask * (grain * 0.013 + oilDrop * 0.008) + (1 - yolkMask) * grain * 0.006,
        r: lerp(creamR, yR, yolkMask),
        g: lerp(creamG, yG, yolkMask),
        b: lerp(creamB, yB, yolkMask),
        roughness: lerp(0.20, 0.12, yolkMask),
        sss: 0.60,
        sssR: 255,
        sssG: 155,
        sssB: 85,
        windowGloss: lerp(0.16, 0.30, yolkMask)
      };
    });

    return {
      outer,
      inner,
      shellEdgeColor: 'rgba(255, 250, 248, 0.92)',
      crumbColors: ['#f3d0c1', '#f47b96', '#ffffff', '#ff9c2a']
    };
  }

  // =========================================================================
  // 0b. 七彩水晶修勾 (7-Piece Crystal Jelly Puppy Popping Boba Platter)
  // =========================================================================
  // Exact normalized [-1, 1]^2 centers matching extract_gummies.ps1 (posRadius = 0.485 * size => u = destU * 0.97)
  const JELLY_PUPPY_PODS = [
    { id: 0, cx: 0.000,  cy: 0.000,  r: 0.255, rgb: [255, 132, 36],  pitch: 1.00 }, // Bright Orange
    { id: 1, cx: -0.301, cy: -0.514, r: 0.255, rgb: [102, 218, 142], pitch: 1.14 }, // Mint Green
    { id: 2, cx: 0.301,  cy: -0.514, r: 0.255, rgb: [244, 166, 188], pitch: 1.22 }, // Blush Peach
    { id: 3, cx: -0.582, cy: 0.000,  r: 0.255, rgb: [252, 88, 136],  pitch: 0.93 }, // Strawberry Pink
    { id: 4, cx: 0.582,  cy: 0.000,  r: 0.255, rgb: [74, 196, 238],  pitch: 1.30 }, // Sky Blue
    { id: 5, cx: -0.301, cy: 0.514,  r: 0.255, rgb: [255, 212, 56],  pitch: 1.06 }, // Lemon Yellow
    { id: 6, cx: 0.301,  cy: 0.514,  r: 0.255, rgb: [182, 112, 234], pitch: 0.87 }  // Lavender Purple
  ];

  function buildJellyPuppies(size) {
    const img = EXTERNAL_IMAGES.jelly_puppies;
    const outerCanvas = document.createElement('canvas');
    outerCanvas.width = size;
    outerCanvas.height = size;
    const octx = outerCanvas.getContext('2d');

    if (img) {
      octx.drawImage(img, 0, 0, size, size);
    }

    const imgData = octx.getImageData(0, 0, size, size).data;
    const alphaArr = new Float32Array(size * size);
    for (let i = 0; i < size * size; i++) {
      alphaArr[i] = imgData[i * 4 + 3] / 255;
    }

    const outer = { canvas: outerCanvas, alphaArr, size };

    // Inner Core: Translucent glowing crystal fruit-jam jelly matched to each puppy's candy flavor!
    const inner = renderPBRSurface(size, (u, v) => {
      const px = clamp(Math.floor(((u + 1) * 0.5) * size), 0, size - 1);
      const py = clamp(Math.floor(((v + 1) * 0.5) * size), 0, size - 1);
      const aa = alphaArr[py * size + px];
      if (aa <= 0.01) return null;

      // Find nearest puppy pod for matching translucent fruit-jelly color
      let bestPod = JELLY_PUPPY_PODS[0];
      let bestD = 999;
      for (let k = 0; k < JELLY_PUPPY_PODS.length; k++) {
        const pod = JELLY_PUPPY_PODS[k];
        const d = Math.hypot(u - pod.cx, v - pod.cy);
        if (d < bestD) {
          bestD = d;
          bestPod = pod;
        }
      }

      // Micro air-bubbles inside crystal gummy gel!
      const [bubDist] = worley2D(u * 36 + 5, v * 36 + 2);
      const bubble = smoothstep(0.09, 0.015, bubDist);
      const wave = fbm(u * 10 + 3, v * 10 - 2, 3);

      const coreGlow = 1 - smoothstep(0.0, 0.24, bestD);
      const cR = clamp(bestPod.rgb[0] + coreGlow * 22 + bubble * 65, 0, 255);
      const cG = clamp(bestPod.rgb[1] + coreGlow * 22 + bubble * 65, 0, 255);
      const cB = clamp(bestPod.rgb[2] + coreGlow * 22 + bubble * 65, 0, 255);

      return {
        alpha: aa * 0.94,
        height: clamp(1 - (bestD / 0.27) ** 2, 0.1, 1) * 0.44,
        bump: wave * 0.010 + bubble * 0.012,
        r: cR,
        g: cG,
        b: cB,
        roughness: 0.09,
        sss: 0.72,
        sssR: bestPod.rgb[0],
        sssG: bestPod.rgb[1],
        sssB: bestPod.rgb[2],
        windowGloss: 0.34
      };
    });

    return {
      outer,
      inner,
      pods: JELLY_PUPPY_PODS,
      shellEdgeColor: 'rgba(255, 255, 255, 0.86)',
      crumbColors: ['#ff6b9a', '#ff9436', '#ffd644', '#6ee096', '#56c8f0', '#bc7cf0']
    };
  }

  // =========================================================================
  // 1. 流心咸鸭蛋 (Crispy Salted Duck Egg)
  // =========================================================================
  function eggSignedDist(u, v) {
    // Tilted 32 degrees like 00:00.000 in reference video
    const ang = -0.56;
    const c = Math.cos(ang), s = Math.sin(ang);
    const rx = u * c - v * s;
    const ry = u * s + v * c;
    // Asymmetric egg taper: narrower at top-right tip, plumper at bottom-left base
    const taper = 1.0 - 0.13 * ry;
    const ex = rx / (0.64 * taper);
    const ey = ry / 0.81;
    return Math.hypot(ex, ey) - 1.0;
  }

  function buildSaltedEgg(size) {
    const outer = renderPBRSurface(size, (u, v) => {
      const d = eggSignedDist(u, v);
      const aa = 1 - smoothstep(-0.015, 0.008, d);
      if (aa <= 0) return null;
      const r2 = clamp(1 - (d + 1) * (d + 1), 0, 1);
      const h = Math.sqrt(r2) * 0.68;

      // Subtle mineral eggshell pores & speckles
      const n1 = fbm(u * 5.5 + 2.1, v * 5.5 - 1.4, 4);
      const [w1] = worley2D(u * 26 + 4, v * 26 + 7);
      const pore = smoothstep(0.18, 0.0, w1);
      const speckle = smoothstep(0.26, 0.05, worley2D(u * 14 + 11, v * 14 + 3)[0]) * 0.45;
      const bump = n1 * 0.006 - pore * 0.004;

      // Translucent celadon greenish-white shell + faint warm yolk glow deep inside
      const centerGlow = Math.exp(-(u * u + v * v) * 2.8) * 0.12;
      const baseR = lerp(203, 224, 0.5 + n1 * 0.5) - speckle * 26 + centerGlow * 30;
      const baseG = lerp(218, 234, 0.5 + n1 * 0.5) - speckle * 20 + centerGlow * 12;
      const baseB = lerp(212, 228, 0.5 + n1 * 0.5) - speckle * 18;

      return {
        alpha: aa,
        height: h,
        bump,
        r: baseR,
        g: baseG,
        b: baseB,
        roughness: 0.36,
        sss: 0.52,
        sssR: 235,
        sssG: 220,
        sssB: 195,
        windowGloss: 0.07
      };
    });

    // Inner core: Cooked soft white albumen around rich granular molten orange-red salted yolk!
    const inner = renderPBRSurface(size, (u, v) => {
      const d = eggSignedDist(u, v);
      const aa = 1 - smoothstep(-0.015, 0.008, d);
      if (aa <= 0) return null;

      // Yolk center slightly offset
      const yd = Math.hypot((u - 0.03) / 0.43, (v + 0.02) / 0.45);
      const nWarp = fbm(u * 6 + 9, v * 6 + 3, 3) * 0.12;
      const yolkMask = 1 - smoothstep(0.76, 1.02, yd + nWarp);

      // Granular sandy salted yolk micro-texture + red oil droplets
      const grain = fbm(u * 38, v * 38, 3);
      const [oilCell] = worley2D(u * 22 + 5, v * 22 + 9);
      const oilDrop = smoothstep(0.24, 0.04, oilCell) * yolkMask;

      const r2 = clamp(1 - (d + 1) * (d + 1), 0, 1);
      const h = Math.sqrt(r2) * 0.52 + yolkMask * 0.07;
      const bump = yolkMask * (grain * 0.014 + oilDrop * 0.008) + (1 - yolkMask) * fbm(u * 9, v * 9, 3) * 0.008;

      // Albumen creamy white -> rich vermilion molten yolk (#e95915 -> #ff8524)
      const albR = 244 + grain * 6;
      const albG = 240 + grain * 6;
      const albB = 230 + grain * 6;

      const yR = 236 + grain * 18 + oilDrop * 18;
      const yG = 94 + grain * 26 - oilDrop * 16 + (1 - yd) * 24;
      const yB = 18 + grain * 10;

      return {
        alpha: aa,
        height: h,
        bump,
        r: lerp(albR, yR, yolkMask),
        g: lerp(albG, yG, yolkMask),
        b: lerp(albB, yB, yolkMask),
        roughness: lerp(0.28, 0.16, yolkMask),
        sss: 0.55,
        sssR: 255,
        sssG: 130,
        sssB: 40,
        windowGloss: lerp(0.10, 0.28, yolkMask)
      };
    });

    return { outer, inner, shellEdgeColor: '#eef5f2', crumbColors: ['#cfe0db', '#e5efec', '#b7cbc5'] };
  }

  // =========================================================================
  // 2. 耙耙柑 (Peelable Papagan Mandarin Orange)
  // =========================================================================
  function mandarinRadius(ang) {
    // Subtle 10-segment organic citrus roundness
    return 0.77 + 0.012 * Math.cos(ang * 10) + 0.014 * Math.sin(ang * 3 + 0.8);
  }

  function buildPapagan(size) {
    // Outer bumpy orange rind with raised collar & green-brown stem button
    const outer = renderPBRSurface(size, (u, v) => {
      // Stem crown slightly shifted toward upper center (0, -0.16) like 00:02.667
      const r = Math.hypot(u, v);
      const ang = Math.atan2(v, u);
      const maxR = mandarinRadius(ang);
      const d = r / maxR - 1.0;
      const aa = 1 - smoothstep(-0.015, 0.008, d);
      if (aa <= 0) return null;

      const sphereZ = Math.sqrt(clamp(1 - (r / maxR) * (r / maxR), 0, 1)) * 0.72;

      // Characteristic Papagan raised top collar around (0.02, -0.14)
      const cx = u - 0.02, cy = v + 0.14;
      const cr = Math.hypot(cx, cy);
      const cAng = Math.atan2(cy, cx);
      const collarWobble = 0.25 + 0.035 * fbm(cx * 9 + 3, cy * 9 + 5, 3);
      const collarBump = Math.exp(-((cr - collarWobble * 0.65) ** 2) / 0.028) * 0.09 * (1 - smoothstep(0.28, 0.36, cr));
      // Radial creases around collar
      const crease = Math.pow(Math.abs(Math.sin(cAng * 7 + fbm(u * 5, v * 5, 2) * 2)), 0.6) *
        smoothstep(0.06, 0.22, cr) * (1 - smoothstep(0.24, 0.48, cr)) * 0.022;

      // Citrus oil-gland pore dimples (Worley F1 pits!)
      const [poreDist] = worley2D(u * 34 + 3.1, v * 34 + 8.7);
      const dimple = -smoothstep(0.28, 0.02, poreDist) * 0.013;
      const macroWave = fbm(u * 7 + 1, v * 7 + 2, 3) * 0.016;

      // Stem button in center of collar
      const stemMask = 1 - smoothstep(0.042, 0.058, cr);
      const stemRing = smoothstep(0.025, 0.048, cr) * (1 - smoothstep(0.048, 0.068, cr));

      const height = sphereZ + collarBump - crease + stemRing * 0.025 - stemMask * 0.015;
      const bump = stemMask > 0.5 ? fbm(u * 45, v * 45, 3) * 0.01 : (dimple + macroWave);

      const nCol = fbm(u * 4.5 + 12, v * 4.5 + 7, 3);
      let R = 244 + nCol * 16 + dimple * 450;
      let G = 122 + nCol * 28 + collarBump * 140 + dimple * 320;
      let B = 20 + nCol * 12;

      if (stemMask > 0.01) {
        const woody = fbm(u * 40, v * 40, 2);
        const sR = 138 + woody * 35;
        const sG = 132 + woody * 30;
        const sB = 72 + woody * 20;
        R = lerp(R, sR, stemMask);
        G = lerp(G, sG, stemMask);
        B = lerp(B, sB, stemMask);
      }

      return {
        alpha: aa,
        height,
        bump,
        r: R,
        g: G,
        b: B,
        roughness: lerp(0.27, 0.65, stemMask),
        sss: 0.48,
        sssR: 255,
        sssG: 145,
        sssB: 30,
        windowGloss: 0.12 * (1 - stemMask)
      };
    });

    // Middle layer: Peeled whole mandarin segments wrapped in lacy white pith (橘络)!
    const inner = renderPBRSurface(size, (u, v) => {
      const cx = u - 0.01, cy = v + 0.02;
      const r = Math.hypot(cx, cy);
      const ang = Math.atan2(cy, cx);
      const segWave = Math.abs(Math.cos(ang * 5.5 + 0.2 * Math.sin(ang * 2)));
      const maxR = 0.72 + 0.018 * segWave;
      const d = r / maxR - 1.0;
      const aa = 1 - smoothstep(-0.016, 0.008, d);
      if (aa <= 0) return null;

      // 11 plump radial citrus segments
      const segPhase = Math.abs(Math.sin(ang * 5.5 + fbm(u * 3, v * 3, 2) * 0.25));
      const segGroove = 1 - smoothstep(0.0, 0.24, segPhase);
      const centerHole = 1 - smoothstep(0.03, 0.11, r);

      // Juicy vesicles inside segment + lacy white pith network (Worley F2-F1 veins!)
      const [vDist] = worley2D(u * 28 + 2, v * 28 + 6);
      const [, pithEdge1] = worley2D(u * 11 + 4, v * 11 + 1);
      const [, pithEdge2] = worley2D(u * 21 + 9, v * 21 + 5);

      const pithNet = clamp(
        (1 - smoothstep(0.0, 0.065, pithEdge1)) * 0.82 +
        (1 - smoothstep(0.0, 0.045, pithEdge2)) * 0.48 +
        segGroove * 0.88 +
        centerHole * 0.95,
        0,
        1
      );

      const sphereZ = Math.sqrt(clamp(1 - (r / maxR) * (r / maxR), 0, 1)) * 0.65;
      const height = sphereZ - segGroove * 0.045 - centerHole * 0.08;
      const bump = pithNet * 0.012 - smoothstep(0.22, 0.0, vDist) * 0.007 * (1 - pithNet);

      // Translucent coral-orange fruit flesh vs creamy-white fibrous pith
      const fleshR = 238 + (0.25 - vDist) * 45;
      const fleshG = 118 + (0.25 - vDist) * 40;
      const fleshB = 46 + (0.25 - vDist) * 20;

      const pithR = 246;
      const pithG = 237;
      const pithB = 220;

      const pMix = clamp(pithNet * 0.88 + 0.14, 0, 1);

      return {
        alpha: aa,
        height,
        bump,
        r: lerp(fleshR, pithR, pMix),
        g: lerp(fleshG, pithG, pMix),
        b: lerp(fleshB, pithB, pMix),
        roughness: lerp(0.22, 0.68, pMix),
        sss: 0.56,
        sssR: 255,
        sssG: 140,
        sssB: 55
      };
    });

    // Crushed juicy pulp layer when user squeezes the peeled mandarin!
    const pulp = renderPBRSurface(size, (u, v) => {
      const r = Math.hypot(u - 0.01, v + 0.02);
      const maxR = 0.73;
      const aa = 1 - smoothstep(-0.02, 0.01, r / maxR - 1);
      if (aa <= 0) return null;
      const [vesicle, edge] = worley2D(u * 24 + 7, v * 24 + 3);
      const sac = 1 - smoothstep(0.0, 0.28, vesicle);
      const membrane = (1 - smoothstep(0.0, 0.035, edge)) * 0.35;
      return {
        alpha: aa,
        height: Math.sqrt(clamp(1 - (r / maxR) ** 2, 0, 1)) * 0.48,
        bump: sac * 0.018 + membrane * 0.008,
        r: lerp(245, 252, membrane),
        g: lerp(114 + sac * 32, 232, membrane),
        b: lerp(22 + sac * 14, 205, membrane),
        roughness: 0.12,
        sss: 0.68,
        sssR: 255,
        sssG: 150,
        sssB: 30,
        windowGloss: 0.28
      };
    });

    return {
      outer,
      inner,
      pulp,
      shellEdgeColor: '#f8eedc',
      pithColor: '#f5ebd6',
      crumbColors: ['#f3821e', '#f7ecd8', '#e66c12']
    };
  }

  // =========================================================================
  // 3. 猫猫爪 (Crispy Cat Paw Marshmallow Squishy)
  // =========================================================================
  function pawFields(u, v) {
    // Plump cat paw base cushion (matches 00:06.000)
    const baseMain = Math.hypot(u / 0.76, (v - 0.06) / 0.67) - 1.0;
    const toeL1 = Math.hypot((u + 0.47) / 0.27, (v + 0.05) / 0.31) - 1.0;
    const toeL2 = Math.hypot((u + 0.18) / 0.27, (v + 0.29) / 0.33) - 1.0;
    const toeR2 = Math.hypot((u - 0.18) / 0.27, (v + 0.29) / 0.33) - 1.0;
    const toeR1 = Math.hypot((u - 0.47) / 0.27, (v + 0.05) / 0.31) - 1.0;

    let pawD = smin(baseMain, toeL1, 0.26);
    pawD = smin(pawD, toeL2, 0.26);
    pawD = smin(pawD, toeR2, 0.26);
    pawD = smin(pawD, toeR1, 0.26);

    // 4 Pink Toe Beans (rotated slightly outward)
    function rotOval(px, py, cx, cy, rx, ry, theta) {
      const dx = px - cx, dy = py - cy;
      const c = Math.cos(theta), s = Math.sin(theta);
      const lx = dx * c + dy * s;
      const ly = -dx * s + dy * c;
      return Math.hypot(lx / rx, ly / ry) - 1.0;
    }

    const bean1 = rotOval(u, v, -0.45, -0.02, 0.145, 0.185, -0.35);
    const bean2 = rotOval(u, v, -0.17, -0.28, 0.145, 0.195, -0.12);
    const bean3 = rotOval(u, v, 0.17, -0.28, 0.145, 0.195, 0.12);
    const bean4 = rotOval(u, v, 0.45, -0.02, 0.145, 0.185, 0.35);

    // Tri-lobed heart central palm pad
    const palmTop = Math.hypot(u / 0.22, (v - 0.16) / 0.20) - 1.0;
    const palmL = Math.hypot((u + 0.17) / 0.21, (v - 0.29) / 0.18) - 1.0;
    const palmR = Math.hypot((u - 0.17) / 0.21, (v - 0.29) / 0.18) - 1.0;
    const palmD = smin(palmTop, smin(palmL, palmR, 0.22), 0.22);

    let beansD = Math.min(bean1, bean2, bean3, bean4);
    const padD = Math.min(beansD, palmD);

    return { pawD, padD };
  }

  function buildCatPaw(size) {
    const outer = renderPBRSurface(size, (u, v) => {
      const { pawD, padD } = pawFields(u, v);
      const aa = 1 - smoothstep(-0.018, 0.008, pawD);
      if (aa <= 0) return null;

      const baseZ = Math.sqrt(clamp(-pawD * 1.45, 0, 1)) * 0.56;
      const padMask = 1 - smoothstep(-0.04, 0.06, padD);
      const padZ = Math.sqrt(clamp(-padD * 1.9, 0, 1)) * 0.15 * padMask;

      // Radial short plush/flocked fur fibers on white base + fine waxy skin on pink pads
      const ang = Math.atan2(v - 0.1, u);
      const r = Math.hypot(u, v - 0.1);
      const furNoise = noise2D(Math.cos(ang) * 28 + r * 12, Math.sin(ang) * 28 + r * 12) * 0.5 +
        noise2D(ang * 42, r * 18) * 0.5;
      const padGrain = fbm(u * 35, v * 35, 3);

      const bump = lerp(furNoise * 0.011, padGrain * 0.006, padMask);

      // Creamy warm white fur (#f5ede8) + soft pastel strawberry-pink pads (#f2a7b3)
      const furShade = furNoise * 10;
      const wR = 244 + furShade;
      const wG = 235 + furShade;
      const wB = 229 + furShade;

      const pR = 243 + padGrain * 10;
      const pG = 166 + padGrain * 12;
      const pB = 177 + padGrain * 12;

      // Soft airbrushed pink blush halo around pads
      const blush = 1 - smoothstep(-0.05, 0.14, padD);

      return {
        alpha: aa,
        height: baseZ + padZ,
        bump,
        r: lerp(wR, pR, blush),
        g: lerp(wG, pG, blush),
        b: lerp(wB, pB, blush),
        roughness: lerp(0.62, 0.44, padMask),
        sss: 0.54,
        sssR: 252,
        sssG: 175,
        sssB: 185
      };
    });

    // Inner marshmallow / mochi filling (stretchy silky white + pink cream!)
    const inner = renderPBRSurface(size, (u, v) => {
      const { pawD, padD } = pawFields(u, v);
      const aa = 1 - smoothstep(-0.018, 0.008, pawD);
      if (aa <= 0) return null;

      const swirl = fbm(u * 7 + 3, v * 7 - 2, 3) * 0.12;
      const pinkZone = 1 - smoothstep(-0.06, 0.18, padD + swirl);
      // Silky pulled marshmallow strands
      const strand = noise2D(u * 26 + swirl * 12, v * 10 - swirl * 10);

      const baseZ = Math.sqrt(clamp(-pawD * 1.4, 0, 1)) * 0.48;
      return {
        alpha: aa,
        height: baseZ,
        bump: strand * 0.012,
        r: lerp(248, 244, pinkZone) + strand * 6,
        g: lerp(243, 162, pinkZone) + strand * 6,
        b: lerp(240, 178, pinkZone) + strand * 6,
        roughness: 0.22,
        sss: 0.60,
        sssR: 255,
        sssG: 175,
        sssB: 192,
        windowGloss: 0.16
      };
    });

    return { outer, inner, shellEdgeColor: '#fff8f9', crumbColors: ['#f4b0bc', '#f6eee9', '#efa0ae'] };
  }

  // =========================================================================
  // 4. 星空球 (Bursting Glossy Galaxy Ball)
  // =========================================================================
  function buildGalaxyBall(size) {
    const R_MAX = 0.77;
    const outer = renderPBRSurface(size, (u, v) => {
      const r = Math.hypot(u, v);
      const d = r / R_MAX - 1.0;
      const aa = 1 - smoothstep(-0.014, 0.007, d);
      if (aa <= 0) return null;

      const nr = r / R_MAX;
      const z = Math.sqrt(clamp(1 - nr * nr, 0, 1));

      // 3D spherical nebula coordinates
      const sx = u / R_MAX, sy = v / R_MAX;
      const warp = fbm(sx * 3.2 + 1.7, sy * 3.2 + 4.3, 4);
      const nebula1 = fbm(sx * 2.6 + warp * 1.8, sy * 2.6 - warp * 1.5, 4);
      const milkyBand = Math.exp(-((sx * 0.7 + sy * 0.7 + warp * 0.35) ** 2) / 0.14);

      // Multi-scale glittering stars (fine dust + bright diamond stars)
      const [star1] = worley2D(u * 48 + 3.3, v * 48 + 9.1);
      const [star2] = worley2D(u * 23 + 17.2, v * 23 + 5.4);
      const glitterSmall = smoothstep(0.085, 0.015, star1);
      const glitterBig = smoothstep(0.065, 0.01, star2);
      const goldTint = noise2D(u * 19, v * 19) > 0.15 ? 1 : 0;

      // Deep indigo-violet cosmic palette (#2e1c6e -> #6c46c9 -> #9a6be8)
      let cR = 64 + nebula1 * 55 + milkyBand * 68;
      let cG = 42 + nebula1 * 38 + milkyBand * 46;
      let cB = 138 + nebula1 * 62 + milkyBand * 64;

      const starAmt = clamp(glitterSmall * 0.85 + glitterBig * 1.15, 0, 1);
      cR = lerp(cR, goldTint ? 255 : 245, starAmt);
      cG = lerp(cG, goldTint ? 236 : 248, starAmt);
      cB = lerp(cB, goldTint ? 190 : 255, starAmt);

      return {
        alpha: aa,
        height: z * 0.77,
        bump: fbm(u * 16, v * 16, 2) * 0.002,
        r: cR,
        g: cG,
        b: cB,
        roughness: 0.08,
        sss: 0.38,
        sssR: 155,
        sssG: 90,
        sssB: 245,
        windowGloss: 0.56 // Strong curved studio window highlight like 00:10.000!
      };
    });

    // Inner bursting neon magenta + electric cyan + cosmic violet galaxy slime!
    const inner = renderPBRSurface(size, (u, v) => {
      const r = Math.hypot(u, v);
      const d = r / R_MAX - 1.0;
      const aa = 1 - smoothstep(-0.015, 0.008, d);
      if (aa <= 0) return null;

      const w1 = fbm(u * 4.5 + 8, v * 4.5 + 2, 4);
      const w2 = fbm(u * 6.5 - w1 * 2.4, v * 6.5 + w1 * 2.4, 4);

      const pinkRibbon = smoothstep(-0.1, 0.35, w2);
      const cyanPool = smoothstep(0.12, 0.48, -w2 + w1 * 0.5);

      const [st1] = worley2D(u * 42 + 6, v * 42 + 2);
      const sparkle = smoothstep(0.075, 0.012, st1);

      // Base violet (#6c3ce9) -> Neon hot pink (#ff4ec8) -> Electric aqua (#58e8ff)
      let R = lerp(112, 255, pinkRibbon);
      let G = lerp(62, 86, pinkRibbon);
      let B = lerp(225, 206, pinkRibbon);

      R = lerp(R, 95, cyanPool * 0.85);
      G = lerp(G, 232, cyanPool * 0.85);
      B = lerp(B, 255, cyanPool * 0.85);

      R = lerp(R, 255, sparkle);
      G = lerp(G, 252, sparkle);
      B = lerp(B, 255, sparkle);

      return {
        alpha: aa,
        height: Math.sqrt(clamp(1 - (r / R_MAX) ** 2, 0, 1)) * 0.62,
        bump: w2 * 0.015,
        r: R,
        g: G,
        b: B,
        roughness: 0.11,
        sss: 0.62,
        sssR: 255,
        sssG: 90,
        sssB: 220,
        windowGloss: 0.32
      };
    });

    return { outer, inner, shellEdgeColor: '#b99cff', crumbColors: ['#4d339e', '#7b56d6', '#e958c9'] };
  }

  // =========================================================================
  // 5. 加班小人 (Chubby White Mochi Overtime Stress Mascot)
  // =========================================================================
  function capsuleDist(px, py, ax, ay, bx, by, r) {
    const pax = px - ax, pay = py - ay;
    const bax = bx - ax, bay = by - ay;
    const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay), 0, 1);
    return Math.hypot(pax - bax * h, pay - bay * h) - r;
  }

  function dollSDF(u, v) {
    const head = Math.hypot(u / 0.33, (v + 0.44) / 0.30) - 1.0;
    const torso = Math.hypot(u / 0.36, (v - 0.06) / 0.38) - 1.0;
    const armL = capsuleDist(u, v, -0.22, -0.10, -0.54, 0.04, 0.145) / 0.32;
    const armR = capsuleDist(u, v, 0.22, -0.10, 0.54, 0.04, 0.145) / 0.32;
    const legL = capsuleDist(u, v, -0.15, 0.28, -0.24, 0.64, 0.16) / 0.32;
    const legR = capsuleDist(u, v, 0.15, 0.28, 0.24, 0.64, 0.16) / 0.32;

    let d = smin(head, torso, 0.18);
    d = smin(d, armL, 0.16);
    d = smin(d, armR, 0.16);
    d = smin(d, legL, 0.16);
    d = smin(d, legR, 0.16);
    return d;
  }

  function buildOvertimeDoll(size) {
    // Stamp neat handwritten "加班" + tired "=_=" face onto an offscreen mask canvas!
    const inkCanvas = document.createElement('canvas');
    inkCanvas.width = size;
    inkCanvas.height = size;
    const ictx = inkCanvas.getContext('2d');
    ictx.clearRect(0, 0, size, size);

    const cx = size * 0.5;
    // Tired half-closed eyes & sigh mouth on head (v ~ -0.44 => y ~ 0.28 * size)
    const headY = size * 0.28;
    ictx.strokeStyle = '#2d2926';
    ictx.fillStyle = '#2d2926';
    ictx.lineCap = 'round';
    ictx.lineJoin = 'round';
    ictx.lineWidth = size * 0.015;

    // Left & right droopy eyes
    [-1, 1].forEach((dir) => {
      const ex = cx + dir * size * 0.068;
      ictx.beginPath();
      ictx.moveTo(ex - size * 0.026, headY - size * 0.005);
      ictx.lineTo(ex + size * 0.026, headY + dir * size * 0.004);
      ictx.stroke();
      // Dark eye-bag arc underneath!
      ictx.save();
      ictx.strokeStyle = 'rgba(95, 82, 98, 0.45)';
      ictx.lineWidth = size * 0.009;
      ictx.beginPath();
      ictx.arc(ex, headY + size * 0.008, size * 0.02, 0.15 * Math.PI, 0.85 * Math.PI);
      ictx.stroke();
      ictx.restore();
    });

    // Wavy tired mouth
    ictx.lineWidth = size * 0.012;
    ictx.beginPath();
    ictx.moveTo(cx - size * 0.024, headY + size * 0.045);
    ictx.quadraticCurveTo(cx, headY + size * 0.034, cx + size * 0.024, headY + size * 0.046);
    ictx.stroke();

    // Vertical "加 / 班" handwritten text on belly
    ictx.font = `700 ${Math.round(size * 0.095)}px "Microsoft YaHei", "PingFang SC", sans-serif`;
    ictx.textAlign = 'center';
    ictx.textBaseline = 'middle';
    ictx.fillText('加', cx, size * 0.475);
    ictx.fillText('班', cx, size * 0.585);

    const inkData = ictx.getImageData(0, 0, size, size).data;

    const outer = renderPBRSurface(size, (u, v) => {
      const d = dollSDF(u, v);
      const aa = 1 - smoothstep(-0.02, 0.008, d);
      if (aa <= 0) return null;

      const px = clamp(Math.floor(((u + 1) * 0.5) * size), 0, size - 1);
      const py = clamp(Math.floor(((v + 1) * 0.5) * size), 0, size - 1);
      const pIdx = (py * size + px) * 4;
      const inkA = inkData[pIdx + 3] / 255;

      const powder = fbm(u * 26, v * 26, 3);
      const z = Math.sqrt(clamp(-d * 1.4, 0, 1)) * 0.52;

      // Blush cheeks
      const blushL = Math.exp(-(((u + 0.17) ** 2 + (v + 0.39) ** 2)) / 0.0045);
      const blushR = Math.exp(-(((u - 0.17) ** 2 + (v + 0.39) ** 2)) / 0.0045);
      const blush = clamp((blushL + blushR) * 0.45, 0, 0.5);

      let R = lerp(245 + powder * 8, 246, blush);
      let G = lerp(242 + powder * 8, 182, blush);
      let B = lerp(238 + powder * 8, 188, blush);

      if (inkA > 0.01) {
        R = lerp(R, inkData[pIdx], inkA * 0.88);
        G = lerp(G, inkData[pIdx + 1], inkA * 0.88);
        B = lerp(B, inkData[pIdx + 2], inkA * 0.88);
      }

      return {
        alpha: aa,
        height: z,
        bump: powder * 0.008 - inkA * 0.004,
        r: R,
        g: G,
        b: B,
        roughness: 0.58,
        sss: 0.52,
        sssR: 248,
        sssG: 235,
        sssB: 228
      };
    });

    // Inner bursting rainbow/matcha-peach decompression mochi slime!
    const inner = renderPBRSurface(size, (u, v) => {
      const d = dollSDF(u, v);
      const aa = 1 - smoothstep(-0.02, 0.008, d);
      if (aa <= 0) return null;

      const sw = fbm(u * 5 + 2, v * 5 + 7, 3);
      const band = Math.sin((u + v) * 5 + sw * 4) * 0.5 + 0.5;
      // Pastel mint-matcha (#7fe3b3) & warm peach-pink (#ff9eb5) & creamy yellow (#ffe48f)
      const R = lerp(135, 255, band);
      const G = lerp(232, 165, band) + sw * 20;
      const B = lerp(188, 186, band);

      return {
        alpha: aa,
        height: Math.sqrt(clamp(-d * 1.35, 0, 1)) * 0.45,
        bump: sw * 0.014,
        r: R,
        g: G,
        b: B,
        roughness: 0.16,
        sss: 0.58,
        sssR: 255,
        sssG: 190,
        sssB: 175,
        windowGloss: 0.24
      };
    });

    return { outer, inner, shellEdgeColor: '#ffffff', crumbColors: ['#f3f0ec', '#e3dfd9', '#9be5c0'] };
  }

  // =========================================================================
  // 6. 草莓挞 (Crispy Glazed Strawberry Custard Tart)
  // =========================================================================
  function buildStrawberryTart(size) {
    const outer = renderPBRSurface(size, (u, v) => {
      const r = Math.hypot(u, v);
      const ang = Math.atan2(v, u);
      // 16-scallop fluted pastry crust rim
      const flute = Math.cos(ang * 16) * 0.018;
      const maxR = 0.76 + flute;
      const d = r / maxR - 1.0;
      const aa = 1 - smoothstep(-0.015, 0.008, d);
      if (aa <= 0) return null;

      const crustMask = smoothstep(0.58, 0.64, r);
      const crumbNoise = fbm(u * 26, v * 26, 4);

      // Arrange 7 strawberry wedges in a ring + 1 center berry!
      let berryMask = 0;
      let berrySeed = 0;
      let berryHighlight = 0;
      const berries = [{ cx: 0, cy: 0, br: 0.20 }];
      for (let k = 0; k < 7; k++) {
        const ba = (k / 7) * Math.PI * 2 + 0.2;
        berries.push({ cx: Math.cos(ba) * 0.37, cy: Math.sin(ba) * 0.37, br: 0.185 });
      }
      for (let i = 0; i < berries.length; i++) {
        const b = berries[i];
        const bd = Math.hypot(u - b.cx, v - b.cy) / b.br;
        if (bd < 1.12) {
          const m = 1 - smoothstep(0.86, 1.04, bd);
          if (m > berryMask) {
            berryMask = m;
            const [sDist] = worley2D((u - b.cx) * 38 + i * 3, (v - b.cy) * 38 + i * 5);
            berrySeed = smoothstep(0.14, 0.02, sDist) * smoothstep(0.25, 0.55, bd);
            berryHighlight = 1 - smoothstep(0.0, 0.36, bd); // Lighter strawberry inner core
          }
        }
      }

      berryMask *= (1 - crustMask);

      const baseZ = Math.sqrt(clamp(1 - (r / maxR) ** 2, 0, 1)) * 0.45;
      const crustZ = crustMask * (0.11 + flute * 1.2);
      const berryZ = berryMask * 0.13;

      // Golden crust (#d9984e) | Vanilla custard (#f9e398) | Glazed ruby strawberry (#df2938)
      let R = 248, G = 226, B = 152; // Custard
      let rough = 0.20;
      let gloss = 0.22;
      let bump = fbm(u * 12, v * 12, 2) * 0.006;

      if (berryMask > 0.01) {
        let bR = lerp(212, 242, berryHighlight * 0.42);
        let bG = lerp(26, 96, berryHighlight * 0.42);
        let bB = lerp(38, 92, berryHighlight * 0.42);
        // Tiny yellow-green strawberry seeds in dimples
        bR = lerp(bR, 238, berrySeed * 0.72);
        bG = lerp(bG, 204, berrySeed * 0.72);
        bB = lerp(bB, 92, berrySeed * 0.72);

        R = lerp(R, bR, berryMask);
        G = lerp(G, bG, berryMask);
        B = lerp(B, bB, berryMask);
        bump = lerp(bump, -berrySeed * 0.013, berryMask);
        rough = lerp(rough, 0.18, berryMask);
        gloss = lerp(gloss, 0.08, berryMask);
      }

      if (crustMask > 0.01) {
        const bake = smoothstep(0.62, 0.76, r);
        const cR = lerp(230, 198, bake) + crumbNoise * 22;
        const cG = lerp(172, 132, bake) + crumbNoise * 18;
        const cB = lerp(96, 62, bake) + crumbNoise * 12;
        R = lerp(R, cR, crustMask);
        G = lerp(G, cG, crustMask);
        B = lerp(B, cB, crustMask);
        bump = lerp(bump, crumbNoise * 0.018, crustMask);
        rough = lerp(rough, 0.68, crustMask);
        gloss = lerp(gloss, 0.02, crustMask);
      }

      return {
        alpha: aa,
        height: baseZ + crustZ + berryZ,
        bump,
        r: R,
        g: G,
        b: B,
        roughness: rough,
        sss: 0.45,
        sssR: 255,
        sssG: 110,
        sssB: 95,
        windowGloss: gloss
      };
    });

    // Inner creamy custard + ruby strawberry jam swirl!
    const inner = renderPBRSurface(size, (u, v) => {
      const r = Math.hypot(u, v);
      const aa = 1 - smoothstep(-0.015, 0.008, r / 0.76 - 1);
      if (aa <= 0) return null;

      const sw = fbm(u * 6 + 4, v * 6 - 3, 4);
      const jam = smoothstep(0.02, 0.28, Math.sin(r * 14 + sw * 6) * (1 - smoothstep(0.5, 0.75, r)));

      return {
        alpha: aa,
        height: Math.sqrt(clamp(1 - (r / 0.76) ** 2, 0, 1)) * 0.44,
        bump: sw * 0.012,
        r: lerp(250, 224, jam),
        g: lerp(230, 36, jam),
        b: lerp(158, 56, jam),
        roughness: 0.16,
        sss: 0.56,
        sssR: 255,
        sssG: 120,
        sssB: 100,
        windowGloss: 0.26
      };
    });

    return { outer, inner, shellEdgeColor: '#f7e5c6', crumbColors: ['#d99a52', '#e43a48', '#fae29c'] };
  }

  // --- Registry & Lazy Caching ---
  const BUILDERS = {
    jelly_puppies: buildJellyPuppies,
    puppy_twins: buildPuppyTwins,
    salted_egg: buildSaltedEgg,
    papagan: buildPapagan,
    cat_paw: buildCatPaw,
    galaxy_ball: buildGalaxyBall,
    overtime_doll: buildOvertimeDoll,
    strawberry_tart: buildStrawberryTart
  };

  const CACHE = new Map();
  const THUMB_CACHE = new Map();

  function getToyTextures(id, size = 480) {
    const key = `${id}_${size}`;
    if (CACHE.has(key)) return CACHE.get(key);
    const fn = BUILDERS[id] || BUILDERS.salted_egg;
    const res = fn(size);
    CACHE.set(key, res);
    return res;
  }

  function getToyThumbnailURL(id) {
    if (THUMB_CACHE.has(id)) return THUMB_CACHE.get(id);
    const fn = BUILDERS[id] || BUILDERS.salted_egg;
    const res = fn(136);
    const url = res.outer.canvas.toDataURL('image/png');
    THUMB_CACHE.set(id, url);
    return url;
  }

  global.SquishyTextures = {
    preloadExternalAssets,
    getToyTextures,
    getToyThumbnailURL
  };
})(window);
