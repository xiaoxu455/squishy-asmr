// js/physics.js
// Real-Time 2.5D Visco-Plastic Soft-Body Engine + Voronoi Crispy Fracture + Peel & Burst Mechanics
// Uses WebGL for seamless 60fps deformable soft-body & live 3D finger-dent shading,
// paired with a high-DPI 2D overlay for pre-baked beveled shards, curling citrus peels, and flying crumbs.

(function (global) {
  'use strict';

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  // Sutherland-Hodgman polygon half-plane clipper: keeps points where (p - mid) . normal <= 0
  function clipPolygonHalfPlane(poly, mx, my, nx, ny) {
    const out = [];
    const n = poly.length;
    if (n === 0) return out;
    for (let i = 0; i < n; i++) {
      const cur = poly[i];
      const prev = poly[(i + n - 1) % n];
      const dCur = (cur.x - mx) * nx + (cur.y - my) * ny;
      const dPrev = (prev.x - mx) * nx + (prev.y - my) * ny;
      const curIn = dCur <= 0;
      const prevIn = dPrev <= 0;
      if (curIn !== prevIn) {
        const t = dPrev / (dPrev - dCur);
        out.push({
          x: prev.x + (cur.x - prev.x) * t,
          y: prev.y + (cur.y - prev.y) * t
        });
      }
      if (curIn) {
        out.push(cur);
      }
    }
    return out;
  }

  // Compute Bounded 2D Voronoi Cells in [-1, 1]^2 via half-plane intersection
  function generateVoronoiCells(numSites, relaxIters = 2, seedVal = 918273) {
    let rng = seedVal >>> 0;
    const rand = () => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 4294967296;
    };

    let sites = [];
    // Rejection sample inside circle r < 0.92 for concentrated organic shards
    while (sites.length < numSites) {
      const x = (rand() * 2 - 1) * 0.92;
      const y = (rand() * 2 - 1) * 0.92;
      if (x * x + y * y <= 0.88) {
        sites.push({ x, y });
      }
    }

    const computeCells = (pts) => {
      const cells = [];
      for (let i = 0; i < pts.length; i++) {
        const si = pts[i];
        let poly = [
          { x: -1, y: -1 },
          { x: 1, y: -1 },
          { x: 1, y: 1 },
          { x: -1, y: 1 }
        ];
        // Sort neighbors by distance for fast early clipping
        const neighbors = [];
        for (let j = 0; j < pts.length; j++) {
          if (i === j) continue;
          const dx = pts[j].x - si.x;
          const dy = pts[j].y - si.y;
          neighbors.push({ j, d2: dx * dx + dy * dy, dx, dy });
        }
        neighbors.sort((a, b) => a.d2 - b.d2);

        for (let k = 0; k < neighbors.length; k++) {
          const nb = neighbors[k];
          if (poly.length < 3) break;
          const sj = pts[nb.j];
          // Slightly inset cut by 0.001 so intact masks never leave gaps when punched
          const mx = (si.x + sj.x) * 0.5;
          const my = (si.y + sj.y) * 0.5;
          poly = clipPolygonHalfPlane(poly, mx, my, nb.dx, nb.dy);
        }
        cells.push({ site: si, poly });
      }
      return cells;
    };

    let cells = computeCells(sites);
    for (let it = 0; it < relaxIters; it++) {
      sites = cells.map((c) => {
        if (c.poly.length < 3) return c.site;
        let cx = 0, cy = 0;
        for (let p of c.poly) {
          cx += p.x;
          cy += p.y;
        }
        return {
          x: clamp(cx / c.poly.length, -0.9, 0.9),
          y: clamp(cy / c.poly.length, -0.9, 0.9)
        };
      });
      cells = computeCells(sites);
    }
    return cells;
  }

  function pointInPoly(px, py, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i].x, yi = poly[i].y;
      const xj = poly[j].x, yj = poly[j].y;
      const intersect = ((yi > py) !== (yj > py)) &&
        (px < (xj - xi) * (py - yi) / (yj - yi + 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  // =========================================================================
  // Main SquishyStage Controller
  // =========================================================================
  class SquishyStage {
    constructor(glCanvas, overlayCanvas, callbacks = {}) {
      this.glCanvas = glCanvas;
      this.overlayCanvas = overlayCanvas;
      this.ctx = overlayCanvas.getContext('2d');
      this.callbacks = callbacks;

      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.width = 400;
      this.height = 400;
      this.toyRadius = 155; // Display radius in CSS px corresponding to [-1, 1] texture space
      this.centerX = 200;
      this.centerY = 200;

      // Deformable Soft-Body Mesh Grid (32x32 vertices over [-1.02, 1.02] UV space)
      this.gridN = 32;
      this.numVerts = this.gridN * this.gridN;
      this.posX = new Float32Array(this.numVerts);
      this.posY = new Float32Array(this.numVerts);
      this.restX = new Float32Array(this.numVerts);
      this.restY = new Float32Array(this.numVerts);
      this.origU = new Float32Array(this.numVerts);
      this.origV = new Float32Array(this.numVerts);
      this.velX = new Float32Array(this.numVerts);
      this.velY = new Float32Array(this.numVerts);
      this.dent = new Float32Array(this.numVerts); // Live finger indentation for 3D shading

      // Multi-touch pointers
      this.pointers = new Map();

      // Toy state
      this.currentToy = null;
      this.texData = null;
      this.texSize = 480;

      // Dynamic offscreen canvases for inner smudge & intact outer shell mask
      this.innerWorkCanvas = document.createElement('canvas');
      this.innerWorkCtx = this.innerWorkCanvas.getContext('2d', { willReadFrequently: false });
      this.smudgeStampCanvas = document.createElement('canvas');
      this.smudgeStampCanvas.width = 96;
      this.smudgeStampCanvas.height = 96;
      this.smudgeStampCtx = this.smudgeStampCanvas.getContext('2d');

      this.outerWorkCanvas = document.createElement('canvas');
      this.outerWorkCtx = this.outerWorkCanvas.getContext('2d');

      this.innerTexDirty = false;
      this.outerTexDirty = false;

      // Fracture shards / Peel patches / Crumbs / Droplets
      this.shards = [];
      this.discardedPeels = [];
      this.crumbs = [];
      this.spawnAnim = 1.0; // 0 -> 1 drop-in bounce
      this.shakeMag = 0;

      // Burst / Pop-Tray mode state
      this.hasBurst = false;
      this.burstPressure = 0;
      this.burstTarget = { x: 0.25, y: -0.15 };
      this.pods = [];

      this._initWebGL();
      this._bindEvents();
      this.resize();

      this._lastTime = performance.now();
      this._raf = requestAnimationFrame((t) => this._loop(t));
    }

    _initWebGL() {
      const gl = this.glCanvas.getContext('webgl', {
        alpha: true,
        premultipliedAlpha: false,
        antialias: true
      });
      this.gl = gl;
      if (!gl) return;

      const vsSrc = `
        attribute vec2 a_pos;
        attribute vec2 a_uv;
        attribute float a_dent;
        attribute float a_strain;
        uniform vec2 u_res;
        varying vec2 v_uv;
        varying float v_dent;
        varying float v_strain;
        void main() {
          vec2 clip = (a_pos / u_res) * 2.0 - 1.0;
          gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
          v_uv = a_uv;
          v_dent = a_dent;
          v_strain = a_strain;
        }
      `;

      const fsSrc = `
        precision mediump float;
        varying vec2 v_uv;
        varying float v_dent;
        varying float v_strain;
        uniform sampler2D u_innerTex;
        uniform sampler2D u_outerTex;
        uniform float u_pass; // 0.0 = drop shadow, 1.0 = inner + intact outer
        uniform float u_burstGlow;

        void main() {
          if (v_uv.x < 0.0 || v_uv.x > 1.0 || v_uv.y < 0.0 || v_uv.y > 1.0) {
            discard;
          }
          vec4 innerC = texture2D(u_innerTex, v_uv);
          vec4 outerC = texture2D(u_outerTex, v_uv);

          if (u_pass < 0.5) {
            float a = max(innerC.a, outerC.a);
            if (a < 0.02) discard;
            gl_FragColor = vec4(0.22, 0.17, 0.12, a * 0.19);
            return;
          }

          // Composite intact outer over inner core
          float outA = outerC.a + innerC.a * (1.0 - outerC.a);
          if (outA < 0.01) discard;

          vec3 col = mix(innerC.rgb, outerC.rgb, outerC.a);

          // Live 3D tactile deformation lighting!
          // Compression ridges (v_strain < 0) catch glossy wet highlights; finger dents get soft crease AO
          float ridge = clamp(-v_strain * 1.4, 0.0, 0.45);
          float exposed = 1.0 - outerC.a;
          float wetSpec = ridge * (0.28 + 0.55 * exposed) + clamp(v_dent * 0.35, 0.0, 0.25) * exposed;
          float dentAO = 1.0 - clamp(v_dent * 0.24, 0.0, 0.24);

          col = col * dentAO + vec3(1.0, 0.98, 0.95) * wetSpec;

          // Subsurface neon glow right before bursting!
          if (u_burstGlow > 0.01) {
            col += vec3(0.95, 0.28, 0.82) * (u_burstGlow * 0.35 * (0.5 + 0.5 * v_dent));
          }

          gl_FragColor = vec4(clamp(col, 0.0, 1.0), outA);
        }
      `;

      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        return s;
      };

      const prog = gl.createProgram();
      gl.attachShader(prog, compile(gl.VERTEX_SHADER, vsSrc));
      gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
      gl.linkProgram(prog);
      gl.useProgram(prog);
      this.glProg = prog;

      // Build static triangle index buffer for gridN x gridN
      const N = this.gridN;
      const indices = new Uint16Array((N - 1) * (N - 1) * 6);
      let ptr = 0;
      for (let j = 0; j < N - 1; j++) {
        for (let i = 0; i < N - 1; i++) {
          const i0 = j * N + i;
          const i1 = i0 + 1;
          const i2 = i0 + N;
          const i3 = i2 + 1;
          indices[ptr++] = i0;
          indices[ptr++] = i1;
          indices[ptr++] = i2;
          indices[ptr++] = i1;
          indices[ptr++] = i3;
          indices[ptr++] = i2;
        }
      }
      this.numIndices = indices.length;

      this.idxBuf = gl.createBuffer();
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);

      // Interleaved dynamic vertex buffer: [x, y, u, v, dent, strain] = 6 floats per vertex
      this.vertData = new Float32Array(this.numVerts * 6);
      this.vertBuf = gl.createBuffer();

      this.innerGLTex = this._createGLTexture();
      this.outerGLTex = this._createGLTexture();

      this.uRes = gl.getUniformLocation(prog, 'u_res');
      this.uInner = gl.getUniformLocation(prog, 'u_innerTex');
      this.uOuter = gl.getUniformLocation(prog, 'u_outerTex');
      this.uPass = gl.getUniformLocation(prog, 'u_pass');
      this.uBurstGlow = gl.getUniformLocation(prog, 'u_burstGlow');

      this.aPos = gl.getAttribLocation(prog, 'a_pos');
      this.aUV = gl.getAttribLocation(prog, 'a_uv');
      this.aDent = gl.getAttribLocation(prog, 'a_dent');
      this.aStrain = gl.getAttribLocation(prog, 'a_strain');

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }

    _createGLTexture() {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return tex;
    }

    _uploadGLTexture(tex, canvas) {
      const gl = this.gl;
      if (!gl) return;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    }

    resize() {
      const rect = this.overlayCanvas.parentElement.getBoundingClientRect();
      this.dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.width = Math.max(280, rect.width);
      this.height = Math.max(280, rect.height);

      this.glCanvas.width = Math.round(this.width * this.dpr);
      this.glCanvas.height = Math.round(this.height * this.dpr);
      this.overlayCanvas.width = Math.round(this.width * this.dpr);
      this.overlayCanvas.height = Math.round(this.height * this.dpr);

      const oldCx = this.centerX;
      const oldCy = this.centerY;
      const oldR = this.toyRadius;

      const rScale = (this.currentToy && this.currentToy.radiusScale) || 1.0;
      this.centerX = this.width * 0.5;
      this.centerY = this.height * 0.5;
      this.toyRadius = Math.min(this.width, this.height) * 0.42 * rScale;

      if (this.currentToy && oldR > 0) {
        const scale = this.toyRadius / oldR;
        for (let i = 0; i < this.numVerts; i++) {
          this.posX[i] = this.centerX + (this.posX[i] - oldCx) * scale;
          this.posY[i] = this.centerY + (this.posY[i] - oldCy) * scale;
          this.restX[i] = this.centerX + (this.restX[i] - oldCx) * scale;
          this.restY[i] = this.centerY + (this.restY[i] - oldCy) * scale;
        }
      }
    }

    // Load or reset a squishy toy onto the parchment paper!
    loadToy(toyConfig, silent = false) {
      this.currentToy = toyConfig;
      const rScale = (toyConfig && toyConfig.radiusScale) || 1.0;
      this.toyRadius = Math.min(this.width, this.height) * 0.42 * rScale;
      this.pointers.clear();
      this.shards = [];
      this.discardedPeels = [];
      this.crumbs = [];
      this.hasBurst = false;
      this.burstPressure = 0;
      this.spawnAnim = 0.0;
      this.shakeMag = 0;

      if (global.ASMRAudio) {
        global.ASMRAudio.updateSquish(0);
        global.ASMRAudio.updateBurstPressure(0);
        if (!silent) global.ASMRAudio.playSpawn();
      }

      this.texData = global.SquishyTextures.getToyTextures(toyConfig.id, this.texSize);
      this.pods = (this.texData.pods || []).map((p) => ({ ...p, popped: false }));
      const S = this.texSize;

      // Copy pristine inner & outer textures to mutable work canvases
      this.innerWorkCanvas.width = S;
      this.innerWorkCanvas.height = S;
      this.innerWorkCtx.clearRect(0, 0, S, S);
      this.innerWorkCtx.drawImage(this.texData.inner.canvas, 0, 0);

      this.outerWorkCanvas.width = S;
      this.outerWorkCanvas.height = S;
      this.outerWorkCtx.clearRect(0, 0, S, S);
      this.outerWorkCtx.drawImage(this.texData.outer.canvas, 0, 0);

      this._uploadGLTexture(this.innerGLTex, this.innerWorkCanvas);
      this._uploadGLTexture(this.outerGLTex, this.outerWorkCanvas);
      this.innerTexDirty = false;
      this.outerTexDirty = false;

      // Initialize deformable mesh grid
      const N = this.gridN;
      for (let j = 0; j < N; j++) {
        const v = j / (N - 1);
        const ny = v * 2 - 1;
        for (let i = 0; i < N; i++) {
          const u = i / (N - 1);
          const nx = u * 2 - 1;
          const idx = j * N + i;
          this.origU[idx] = u;
          this.origV[idx] = v;
          const wx = this.centerX + nx * this.toyRadius;
          const wy = this.centerY + ny * this.toyRadius;
          this.restX[idx] = wx;
          this.restY[idx] = wy;
          this.posX[idx] = wx;
          this.posY[idx] = wy;
          this.velX[idx] = 0;
          this.velY[idx] = 0;
          this.dent[idx] = 0;
        }
      }

      this._buildShardsOrPeels();
    }

    _buildShardsOrPeels() {
      const mode = this.currentToy.mode;
      const isPeel = mode === 'peel';
      const numCells = isPeel ? 15 : 112;
      const relax = isPeel ? 3 : 2;
      const seed = (Date.now() & 0xfffffff) ^ 0x5a17eb;

      const rawCells = generateVoronoiCells(numCells, relax, seed);
      const alphaArr = this.texData.outer.alphaArr;
      const S = this.texSize;

      for (let i = 0; i < rawCells.length; i++) {
        const cell = rawCells[i];
        if (cell.poly.length < 3) continue;

        // Check if cell centroid lies inside the toy's alpha silhouette
        let cx = 0, cy = 0;
        for (let p of cell.poly) {
          cx += p.x;
          cy += p.y;
        }
        cx /= cell.poly.length;
        cy /= cell.poly.length;

        const px = clamp(Math.floor(((cx + 1) * 0.5) * S), 0, S - 1);
        const py = clamp(Math.floor(((cy + 1) * 0.5) * S), 0, S - 1);
        // Also check vertices in case centroid is near boundary
        let maxAlpha = alphaArr[py * S + px];
        for (let p of cell.poly) {
          const vx = clamp(Math.floor(((p.x + 1) * 0.5) * S), 0, S - 1);
          const vy = clamp(Math.floor(((p.y + 1) * 0.5) * S), 0, S - 1);
          if (alphaArr[vy * S + vx] > maxAlpha) maxAlpha = alphaArr[vy * S + vx];
        }
        if (maxAlpha < 0.12) continue;

        const u = (cx + 1) * 0.5;
        const v = (cy + 1) * 0.5;

        this.shards.push({
          id: i,
          poly: cell.poly, // Normalized [-1, 1]^2 coords
          cx,
          cy,
          u: clamp(u, 0.02, 0.98),
          v: clamp(v, 0.02, 0.98),
          stress: 0,
          state: 'intact', // 'intact' | 'cracked' | 'peeling' | 'detached'
          sprite: null,
          spriteW: 0,
          spriteH: 0,
          spriteOffX: 0,
          spriteOffY: 0,
          // Drift & tilt relative to underlying deformed mesh UV
          driftX: 0,
          driftY: 0,
          driftVX: 0,
          driftVY: 0,
          angle: 0,
          angVel: 0,
          scale: 1,
          // Peel specific
          peelProgress: 0,
          peelDirX: 0,
          peelDirY: 0
        });
      }
    }

    // Map screen CSS coords -> normalized UV [0, 1]^2 using inverse bilinear / nearest mesh triangle lookup
    screenToToyUV(sx, sy) {
      // Fast iterative Newton / closest mesh vertex interpolation
      const N = this.gridN;
      let bestIdx = 0;
      let bestD2 = Infinity;
      for (let idx = 0; idx < this.numVerts; idx++) {
        const dx = this.posX[idx] - sx;
        const dy = this.posY[idx] - sy;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestIdx = idx;
        }
      }

      const gi = bestIdx % N;
      const gj = Math.floor(bestIdx / N);
      // Local Jacobian approximation around (gi, gj)
      const iL = Math.max(0, gi - 1), iR = Math.min(N - 1, gi + 1);
      const jU = Math.max(0, gj - 1), jD = Math.min(N - 1, gj + 1);

      const dXdu = (this.posX[gj * N + iR] - this.posX[gj * N + iL]) / Math.max(1, iR - iL);
      const dYdu = (this.posY[gj * N + iR] - this.posY[gj * N + iL]) / Math.max(1, iR - iL);
      const dXdv = (this.posX[jD * N + gi] - this.posX[jU * N + gi]) / Math.max(1, jD - jU);
      const dYdv = (this.posY[jD * N + gi] - this.posY[jU * N + gi]) / Math.max(1, jD - jU);

      const det = dXdu * dYdv - dXdv * dYdu;
      let di = 0, dj = 0;
      if (Math.abs(det) > 1e-4) {
        const rx = sx - this.posX[bestIdx];
        const ry = sy - this.posY[bestIdx];
        di = (rx * dYdv - ry * dXdv) / det;
        dj = (dXdu * ry - dYdu * rx) / det;
      }

      const u = (gi + clamp(di, -1.5, 1.5)) / (N - 1);
      const v = (gj + clamp(dj, -1.5, 1.5)) / (N - 1);
      return { u, v, nx: u * 2 - 1, ny: v * 2 - 1, distSq: bestD2 };
    }

    // Evaluate deformed world position & local surface rotation at UV (u, v) in [0, 1]^2
    sampleMeshAtUV(u, v) {
      const N = this.gridN;
      const fx = clamp(u, 0, 0.9999) * (N - 1);
      const fy = clamp(v, 0, 0.9999) * (N - 1);
      const i = Math.floor(fx);
      const j = Math.floor(fy);
      const tx = fx - i;
      const ty = fy - j;

      const i00 = j * N + i;
      const i10 = i00 + 1;
      const i01 = i00 + N;
      const i11 = i01 + 1;

      const x0 = lerp(this.posX[i00], this.posX[i10], tx);
      const x1 = lerp(this.posX[i01], this.posX[i11], tx);
      const y0 = lerp(this.posY[i00], this.posY[i10], tx);
      const y1 = lerp(this.posY[i01], this.posY[i11], tx);

      // Local horizontal tangent for organic shard rotation & stretch scale
      const dx = (this.posX[i10] - this.posX[i00]) * (1 - ty) + (this.posX[i11] - this.posX[i01]) * ty;
      const dy = (this.posY[i10] - this.posY[i00]) * (1 - ty) + (this.posY[i11] - this.posY[i01]) * ty;
      const restStep = (2 * this.toyRadius) / (N - 1);
      const localAngle = Math.atan2(dy, dx);
      const localScale = clamp(Math.hypot(dx, dy) / restStep, 0.72, 1.38);

      return {
        x: lerp(x0, x1, ty),
        y: lerp(y0, y1, ty),
        angle: localAngle,
        scale: localScale
      };
    }

    // Punch shard polygon out of outerWorkCanvas & pre-bake beveled shard sprite!
    _detachShard(shard, impulseX = 0, impulseY = 0) {
      if (shard.state === 'detached') return;
      shard.state = 'detached';

      const S = this.texSize;
      const polyPx = shard.poly.map((p) => ({
        x: ((p.x + 1) * 0.5) * S,
        y: ((p.y + 1) * 0.5) * S
      }));

      // Bounding box in texture pixels
      let minX = S, minY = S, maxX = 0, maxY = 0;
      for (let p of polyPx) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const pad = 4;
      minX = Math.max(0, Math.floor(minX - pad));
      minY = Math.max(0, Math.floor(minY - pad));
      maxX = Math.min(S, Math.ceil(maxX + pad));
      maxY = Math.min(S, Math.ceil(maxY + pad));
      const bw = Math.max(4, maxX - minX);
      const bh = Math.max(4, maxY - minY);

      // 1) Bake isolated shard sprite with crisp white brittle wax fracture bevel!
      const sp = document.createElement('canvas');
      sp.width = bw;
      sp.height = bh;
      const sctx = sp.getContext('2d');

      sctx.save();
      sctx.beginPath();
      for (let k = 0; k < polyPx.length; k++) {
        const px = polyPx[k].x - minX;
        const py = polyPx[k].y - minY;
        if (k === 0) sctx.moveTo(px, py);
        else sctx.lineTo(px, py);
      }
      sctx.closePath();
      sctx.clip();

      // Copy from pristine outer shell canvas
      sctx.drawImage(this.texData.outer.canvas, -minX, -minY);

      // Draw crisp translucent brittle wax fracture rim along polygon edges (masked to alpha > 0)
      sctx.globalCompositeOperation = 'source-atop';
      sctx.strokeStyle = this.texData.shellEdgeColor || 'rgba(255,255,255,0.88)';
      sctx.lineWidth = 2.6;
      sctx.lineJoin = 'round';
      sctx.stroke();
      sctx.restore();

      const cxPx = ((shard.cx + 1) * 0.5) * S;
      const cyPx = ((shard.cy + 1) * 0.5) * S;

      shard.sprite = sp;
      shard.spriteW = bw;
      shard.spriteH = bh;
      shard.spriteOffX = minX - cxPx;
      shard.spriteOffY = minY - cyPx;

      // 2) Erase shard polygon from intact outerWorkCanvas so the inner core shows through!
      const octx = this.outerWorkCtx;
      octx.save();
      octx.globalCompositeOperation = 'destination-out';
      octx.beginPath();
      for (let k = 0; k < polyPx.length; k++) {
        if (k === 0) octx.moveTo(polyPx[k].x, polyPx[k].y);
        else octx.lineTo(polyPx[k].x, polyPx[k].y);
      }
      octx.closePath();
      octx.fillStyle = '#000';
      octx.fill();
      // Slight 0.8px stroke expand to ensure zero leftover fringe
      octx.lineWidth = 1.2;
      octx.stroke();
      octx.restore();
      this.outerTexDirty = true;

      // 3) Give shard slight outward separation drift + rotation + flying crumbs!
      shard.driftVX += impulseX + (Math.random() - 0.5) * 28;
      shard.driftVY += impulseY + (Math.random() - 0.5) * 28;
      shard.angVel += (Math.random() - 0.5) * 1.8;

      const worldPos = this.sampleMeshAtUV(shard.u, shard.v);
      this._spawnCrumbs(worldPos.x, worldPos.y, 2 + Math.floor(Math.random() * 2), false);

      if (global.ASMRAudio) {
        if (this.currentToy && this.currentToy.filmCrispy) {
          global.ASMRAudio.playFilmCrinkle(0.6 + Math.random() * 0.35);
        } else {
          global.ASMRAudio.playCrack(0.55 + Math.random() * 0.4);
        }
      }
    }

    // Complete tearing off a 耙耙柑 citrus peel piece and toss it onto the parchment paper!
    _completePeelPiece(shard, pullDirX, pullDirY) {
      if (shard.state === 'detached') return;
      this._detachShard(shard, 0, 0);

      const worldPos = this.sampleMeshAtUV(shard.u, shard.v);
      const len = Math.hypot(pullDirX, pullDirY) || 1;
      const dx = pullDirX / len;
      const dy = pullDirY / len;

      // Land on the outer margin of the baking paper (like frames 00:04.333 - 00:05.667!)
      const landDist = this.toyRadius * (1.02 + Math.random() * 0.24);
      const targetX = clamp(this.centerX + dx * landDist, 48, this.width - 48);
      const targetY = clamp(this.centerY + dy * landDist, 48, this.height - 48);

      this.discardedPeels.push({
        shard,
        x: worldPos.x,
        y: worldPos.y,
        tx: targetX,
        ty: targetY,
        rot: (Math.random() - 0.5) * 1.2,
        tRot: Math.atan2(dy, dx) + (Math.random() - 0.5) * 0.9,
        progress: 0
      });

      this._spawnCrumbs(worldPos.x, worldPos.y, 4, false);
      if (global.ASMRAudio) {
        global.ASMRAudio.playPeelGrain(0.95, true);
      }
    }

    _spawnCrumbs(wx, wy, count, isJuice = false, customColor = null) {
      if (!this.texData) return;
      const cols = this.texData.crumbColors || ['#eee'];
      for (let i = 0; i < count; i++) {
        if (this.crumbs.length > 160) this.crumbs.shift();
        const ang = Math.random() * Math.PI * 2;
        const spd = (isJuice ? 90 : 55) + Math.random() * 145;
        const size = isJuice ? (2.5 + Math.random() * 4.5) : (2.2 + Math.random() * 4.8);
        const pts = [];
        const nPts = isJuice ? 0 : (3 + Math.floor(Math.random() * 3));
        for (let k = 0; k < nPts; k++) {
          const a = (k / nPts) * Math.PI * 2 + Math.random() * 0.5;
          const r = size * (0.65 + Math.random() * 0.55);
          pts.push({ x: Math.cos(a) * r, y: Math.sin(a) * r });
        }
        this.crumbs.push({
          x: wx,
          y: wy,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          rot: Math.random() * Math.PI * 2,
          vRot: (Math.random() - 0.5) * 9,
          color: customColor || (isJuice ? 'rgba(255, 138, 28, 0.72)' : cols[Math.floor(Math.random() * cols.length)]),
          isJuice,
          size,
          pts,
          life: 1.0
        });
      }
    }

    // Pop an individual crystal jelly puppy pod ("啵噗!") with oozing rainbow fruit jelly!
    _popGummyPod(pod) {
      if (!pod || pod.popped) return;
      pod.popped = true;
      this.shakeMag = Math.max(this.shakeMag, 4.5);

      if (global.ASMRAudio) {
        global.ASMRAudio.playGummyPop(pod.pitch || 1.0);
      }

      // 1) Splash an irregular multi-lobed glossy two-tone fruit-jam burst onto innerWorkCanvas!
      const S = this.texSize;
      const ictx = this.innerWorkCtx;
      const px = ((pod.cx + 1) * 0.5) * S;
      const py = ((pod.cy + 1) * 0.5) * S;
      const splashR = pod.r * 0.5 * S * 1.55;
      const [r, g, b] = pod.rgb;

      ictx.save();
      ictx.globalCompositeOperation = 'source-over';

      // Irregular splatter lobes around the burst puddle
      for (let k = 0; k < 7; k++) {
        const ang = (k / 7) * Math.PI * 2 + pod.id * 0.7;
        const dist = splashR * (0.48 + (k % 3) * 0.16);
        const lobeR = splashR * (0.36 + ((k + 1) % 3) * 0.10);
        const lx = px + Math.cos(ang) * dist;
        const ly = py + Math.sin(ang) * dist;
        const lg = ictx.createRadialGradient(lx, ly, lobeR * 0.1, lx, ly, lobeR);
        lg.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.94)`);
        lg.addColorStop(0.75, `rgba(${r}, ${g}, ${b}, 0.72)`);
        lg.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
        ictx.fillStyle = lg;
        ictx.beginPath();
        ictx.arc(lx, ly, lobeR, 0, Math.PI * 2);
        ictx.fill();
      }

      // Main juicy jam pool + contrasting creamy-bright lava nectar center!
      const grad = ictx.createRadialGradient(px, py, splashR * 0.06, px, py, splashR);
      grad.addColorStop(0, `rgba(255, 250, 240, 0.96)`);
      grad.addColorStop(0.28, `rgba(${Math.min(255, r + 65)}, ${Math.min(255, g + 65)}, ${Math.min(255, b + 65)}, 0.95)`);
      grad.addColorStop(0.68, `rgba(${r}, ${g}, ${b}, 0.90)`);
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
      ictx.fillStyle = grad;
      ictx.beginPath();
      ictx.arc(px, py, splashR, 0, Math.PI * 2);
      ictx.fill();

      // Glossy wet specular bubble highlights on the burst jam
      ictx.fillStyle = 'rgba(255, 255, 255, 0.65)';
      ictx.beginPath();
      ictx.ellipse(px - splashR * 0.24, py - splashR * 0.24, splashR * 0.22, splashR * 0.10, -0.55, 0, Math.PI * 2);
      ictx.fill();
      ictx.beginPath();
      ictx.arc(px + splashR * 0.18, py - splashR * 0.12, splashR * 0.06, 0, Math.PI * 2);
      ictx.fill();
      ictx.restore();
      this.innerTexDirty = true;

      // 2) Blow open the crystal gummy skin shards of this puppy so the burst center is unmistakably wide open!
      for (let shard of this.shards) {
        if (shard.state === 'detached') continue;
        const d = Math.hypot(shard.cx - pod.cx, shard.cy - pod.cy);
        if (d < pod.r * 1.18) {
          const dirX = (shard.cx - pod.cx) / (d + 0.02);
          const dirY = (shard.cy - pod.cy) / (d + 0.02);
          const outX = dirX * 320;
          const outY = dirY * 320;
          const prevSound = global.ASMRAudio ? global.ASMRAudio.soundEnabled : false;
          if (global.ASMRAudio) global.ASMRAudio.soundEnabled = false;
          this._detachShard(shard, outX, outY);
          if (global.ASMRAudio) global.ASMRAudio.soundEnabled = prevSound;

          // Wide outward scatter + rotation; center shards burst into tiny jelly crumbs exposing the lava core!
          shard.driftX += dirX * (22 + Math.random() * 16);
          shard.driftY += dirY * (22 + Math.random() * 16);
          shard.angle += (Math.random() - 0.5) * 0.65;
          shard.angVel += (Math.random() - 0.5) * 9.0;
          if (d < pod.r * 0.68) {
            shard.sprite = null;
          }
        }
      }

      // 3) Elastic radial jelly ripple on the soft-body mesh + 14 colored syrup droplets & jelly chunks!
      const wp = this.sampleMeshAtUV((pod.cx + 1) * 0.5, (pod.cy + 1) * 0.5);
      const ripR = this.toyRadius * 0.44;
      for (let i = 0; i < this.numVerts; i++) {
        const dx = this.posX[i] - wp.x;
        const dy = this.posY[i] - wp.y;
        const dist = Math.hypot(dx, dy);
        if (dist < ripR) {
          const w = (1 - dist / ripR);
          const push = w * this.toyRadius * 0.085;
          this.restX[i] += (dx / (dist + 1)) * push * 0.5;
          this.restY[i] += (dy / (dist + 1)) * push * 0.5;
          this.velX[i] += (dx / (dist + 1)) * w * 260;
          this.velY[i] += (dy / (dist + 1)) * w * 260;
        }
      }

      this._spawnCrumbs(wp.x, wp.y, 14, true, `rgba(${r}, ${g}, ${b}, 0.85)`);
      this._spawnCrumbs(wp.x, wp.y, 5, false, `rgba(${Math.min(255, r + 45)}, ${Math.min(255, g + 45)}, ${Math.min(255, b + 45)}, 0.88)`);
    }

    // Real-time fluid smudge/swirl advection on innerWorkCanvas!
    _smudgeInnerTexture(u0, v0, u1, v1, radiusUV = 0.085, isPeelPulp = false) {
      const S = this.texSize;
      const x0 = u0 * S, y0 = v0 * S;
      const x1 = u1 * S, y1 = v1 * S;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      if (dist < 0.8) return;

      const radPx = Math.max(12, Math.min(44, radiusUV * S));
      const d = radPx * 2;
      const sctx = this.smudgeStampCtx;
      const ictx = this.innerWorkCtx;

      const steps = Math.min(5, Math.ceil(dist / (radPx * 0.35)));
      for (let s = 1; s <= steps; s++) {
        const tPrev = (s - 1) / steps;
        const tCur = s / steps;
        const sx = lerp(x0, x1, tPrev);
        const sy = lerp(y0, y1, tPrev);
        const dx = lerp(x0, x1, tCur);
        const dy = lerp(y0, y1, tCur);

        // Sample source patch into feathered circular stamp
        sctx.clearRect(0, 0, 96, 96);
        sctx.save();
        if (isPeelPulp && this.texData.pulp) {
          // Reveal wet juicy crushed citrus pulp beneath the white pith!
          sctx.drawImage(
            this.texData.pulp.canvas,
            dx - radPx, dy - radPx, d, d,
            0, 0, d, d
          );
        } else {
          sctx.drawImage(
            this.innerWorkCanvas,
            sx - radPx, sy - radPx, d, d,
            0, 0, d, d
          );
        }

        // Feather circular brush falloff
        sctx.globalCompositeOperation = 'destination-in';
        const grad = sctx.createRadialGradient(radPx, radPx, radPx * 0.15, radPx, radPx, radPx);
        grad.addColorStop(0, isPeelPulp ? 'rgba(0,0,0,0.68)' : 'rgba(0,0,0,0.58)');
        grad.addColorStop(0.65, 'rgba(0,0,0,0.28)');
        grad.addColorStop(1, 'rgba(0,0,0,0)');
        sctx.fillStyle = grad;
        sctx.fillRect(0, 0, d, d);
        sctx.restore();

        // Stamp onto innerWorkCanvas (allow rainbow jelly bridging across gaps in pop_tray mode!)
        ictx.save();
        const allowSpread = this.currentToy && this.currentToy.mode === 'pop_tray';
        ictx.globalCompositeOperation = allowSpread ? 'source-over' : 'source-atop';
        ictx.drawImage(this.smudgeStampCanvas, 0, 0, d, d, dx - radPx, dy - radPx, d, d);
        ictx.restore();
      }

      this.innerTexDirty = true;
    }

    // Explosive Burst Mechanic (for 星空球 & 加班小人!)
    _triggerBurst(ruptureNX, ruptureNY) {
      if (this.hasBurst) return;
      this.hasBurst = true;
      this.burstPressure = 0;
      this.shakeMag = 11;

      if (global.ASMRAudio) {
        global.ASMRAudio.playBurst();
      }

      // Normalize rupture direction (default upper-right like 00:11.000 if tapped dead center)
      let dirX = ruptureNX;
      let dirY = ruptureNY;
      const len = Math.hypot(dirX, dirY);
      if (len < 0.08) {
        dirX = 0.68;
        dirY = -0.45;
      } else {
        dirX /= len;
        dirY /= len;
      }

      // 1) Plastically erupt the soft-body mesh lobe outward in the burst direction!
      const N = this.gridN;
      for (let idx = 0; idx < this.numVerts; idx++) {
        const nx = this.origU[idx] * 2 - 1;
        const ny = this.origV[idx] * 2 - 1;
        const align = nx * dirX + ny * dirY;
        const distToRupture = Math.hypot(nx - dirX * 0.45, ny - dirY * 0.45);
        const lobe = Math.exp(-(distToRupture * distToRupture) / 0.36);

        const push = (lobe * 0.34 + Math.max(0, align) * 0.12) * this.toyRadius;
        const spreadX = dirX * push + (nx - dirX * 0.2) * lobe * this.toyRadius * 0.14;
        const spreadY = dirY * push + (ny - dirY * 0.2) * lobe * this.toyRadius * 0.14;

        this.restX[idx] += spreadX * 0.82;
        this.restY[idx] += spreadY * 0.82;
        this.velX[idx] += spreadX * 7.5;
        this.velY[idx] += spreadY * 7.5;
      }

      // 2) Swirl inner galaxy slime outward toward the burst lobe!
      for (let k = 0; k < 5; k++) {
        const su = 0.5 + (Math.random() - 0.5) * 0.18;
        const sv = 0.5 + (Math.random() - 0.5) * 0.18;
        this._smudgeInnerTexture(
          su,
          sv,
          clamp(su + dirX * 0.24, 0.08, 0.92),
          clamp(sv + dirY * 0.24, 0.08, 0.92),
          0.13,
          false
        );
      }

      // 3) Shatter 72% of the glossy outer shell in a shockwave from the rupture zone!
      for (let shard of this.shards) {
        if (shard.state === 'detached') continue;
        const dRupture = Math.hypot(shard.cx - dirX * 0.35, shard.cy - dirY * 0.35);
        if (dRupture < 0.98 || Math.random() < 0.45) {
          const outX = (shard.cx + dirX * 0.5) * 95;
          const outY = (shard.cy + dirY * 0.5) * 95;
          this._detachShard(shard, outX, outY);
        } else {
          this._markShardCracked(shard);
          shard.stress = 0.7;
        }
      }

      const burstOrigin = this.sampleMeshAtUV(0.5 + dirX * 0.28, 0.5 + dirY * 0.28);
      this._spawnCrumbs(burstOrigin.x, burstOrigin.y, 18, false);
    }

    // --- Pointer / Multi-Touch Event Handling ---
    _bindEvents() {
      const el = this.overlayCanvas;

      const getPos = (e) => {
        const r = el.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      };

      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try {
          el.setPointerCapture(e.pointerId);
        } catch (_) {}
        if (global.ASMRAudio) global.ASMRAudio.init();

        const p = getPos(e);
        const uv = this.screenToToyUV(p.x, p.y);

        const ptrState = {
          id: e.pointerId,
          x: p.x,
          y: p.y,
          prevX: p.x,
          prevY: p.y,
          vx: 0,
          vy: 0,
          u: uv.u,
          v: uv.v,
          downTime: performance.now(),
          grabbedPeel: null
        };

        // Check immediate hit interaction
        if (this.currentToy) {
          if (this.currentToy.mode === 'peel') {
            // Grab intact peel patch under finger!
            for (let shard of this.shards) {
              if (shard.state !== 'detached' && pointInPoly(uv.nx, uv.ny, shard.poly)) {
                ptrState.grabbedPeel = shard;
                shard.state = 'peeling';
                if (global.ASMRAudio) global.ASMRAudio.playPeelGrain(0.5, false);
                break;
              }
            }
          } else if (this.currentToy.mode === 'pop_tray') {
            // Instant boba-pop on the tapped crystal jelly puppy!
            for (let pod of this.pods) {
              if (!pod.popped && Math.hypot(uv.nx - pod.cx, uv.ny - pod.cy) <= pod.r) {
                this._popGummyPod(pod);
                break;
              }
            }
          } else if (this.currentToy.mode === 'crispy') {
            // Initial press hairline crack right under finger!
            this._applyCrispFracture(uv.nx, uv.ny, 0, 0, 0.48);
          } else if (this.currentToy.mode === 'burst' && !this.hasBurst) {
            this.burstTarget = { x: uv.nx, y: uv.ny };
          }
        }

        this.pointers.set(e.pointerId, ptrState);
      });

      el.addEventListener('pointermove', (e) => {
        const ptr = this.pointers.get(e.pointerId);
        if (!ptr) return;
        e.preventDefault();
        const p = getPos(e);
        ptr.vx = p.x - ptr.x;
        ptr.vy = p.y - ptr.y;
        ptr.prevX = ptr.x;
        ptr.prevY = ptr.y;
        ptr.x = p.x;
        ptr.y = p.y;

        this._handlePointerDrag(ptr);
      });

      const endPtr = (e) => {
        const ptr = this.pointers.get(e.pointerId);
        if (ptr && ptr.grabbedPeel && ptr.grabbedPeel.state === 'peeling') {
          if (ptr.grabbedPeel.peelProgress > 0.65) {
            this._completePeelPiece(ptr.grabbedPeel, ptr.grabbedPeel.peelDirX, ptr.grabbedPeel.peelDirY);
          } else {
            ptr.grabbedPeel.peelProgress *= 0.4;
          }
        }
        this.pointers.delete(e.pointerId);
        if (this.pointers.size === 0 && global.ASMRAudio) {
          global.ASMRAudio.updateSquish(0);
          if (!this.hasBurst) global.ASMRAudio.updateBurstPressure(0);
        }
      };

      el.addEventListener('pointerup', endPtr);
      el.addEventListener('pointercancel', endPtr);
    }

    _handlePointerDrag(ptr) {
      if (!this.currentToy) return;
      const prevUV = { u: ptr.u, v: ptr.v };
      const curUV = this.screenToToyUV(ptr.x, ptr.y);
      ptr.u = curUV.u;
      ptr.v = curUV.v;

      const moveDist = Math.hypot(ptr.vx, ptr.vy);
      if (moveDist < 0.5) return;

      const mode = this.currentToy.mode;

      // 1) PEEL MODE (耙耙柑)
      if (mode === 'peel') {
        if (ptr.grabbedPeel && ptr.grabbedPeel.state !== 'detached') {
          const shard = ptr.grabbedPeel;
          const worldCenter = this.sampleMeshAtUV(shard.u, shard.v);
          const pullX = ptr.x - worldCenter.x;
          const pullY = ptr.y - worldCenter.y;
          const pullDist = Math.hypot(pullX, pullY);
          shard.peelDirX = pullX;
          shard.peelDirY = pullY;
          shard.peelProgress = clamp(Math.max(shard.peelProgress, pullDist / (this.toyRadius * 0.36)), 0, 1.05);

          if (global.ASMRAudio) {
            global.ASMRAudio.playPeelGrain(0.45 + shard.peelProgress * 0.5, false);
          }

          if (shard.peelProgress >= 1.0) {
            this._completePeelPiece(shard, pullX || ptr.vx, pullY || ptr.vy);
            ptr.grabbedPeel = null;
          }
          return;
        }

        // Check if dragging across an already peeled area -> squish juicy mandarin segments!
        let overIntactPeel = false;
        for (let shard of this.shards) {
          if (shard.state !== 'detached' && pointInPoly(curUV.nx, curUV.ny, shard.poly)) {
            overIntactPeel = true;
            ptr.grabbedPeel = shard;
            shard.state = 'peeling';
            break;
          }
        }

        if (!overIntactPeel && curUV.nx * curUV.nx + curUV.ny * curUV.ny < 0.78) {
          this._deformSoftBody(ptr.x, ptr.y, ptr.vx, ptr.vy, 0.78);
          this._smudgeInnerTexture(prevUV.u, prevUV.v, curUV.u, curUV.v, 0.08, true);
          if (moveDist > 8 && Math.random() < 0.24) {
            this._spawnCrumbs(ptr.x, ptr.y, 1, true);
          }
        }
        return;
      }

      // 2) BURST MODE BEFORE BURST (星空球 / 加班小人)
      if (mode === 'burst' && !this.hasBurst) {
        this._deformSoftBody(ptr.x, ptr.y, ptr.vx * 0.45, ptr.vy * 0.45, 0.3);
        this.burstPressure += moveDist * 0.008;
        this.burstTarget = { x: curUV.nx, y: curUV.ny };
        if (this.burstPressure >= 1.0) {
          this._triggerBurst(curUV.nx, curUV.ny);
        }
        return;
      }

      // 2b) POP_TRAY MODE (七彩水晶修勾: swipe-pop individual puppies + swirl rainbow jelly together!)
      if (mode === 'pop_tray') {
        for (let pod of this.pods) {
          if (!pod.popped && Math.hypot(curUV.nx - pod.cx, curUV.ny - pod.cy) <= pod.r * 0.92) {
            this._popGummyPod(pod);
          }
        }
        this._deformSoftBody(ptr.x, ptr.y, ptr.vx, ptr.vy, 1.05);
        this._applyCrispFracture(curUV.nx, curUV.ny, ptr.vx, ptr.vy, 0.28 + Math.min(0.6, moveDist * 0.03));
        if (Math.hypot(curUV.nx, curUV.ny) < 0.90) {
          this._smudgeInnerTexture(prevUV.u, prevUV.v, curUV.u, curUV.v, 0.105, false);
        }
        return;
      }

      // 3) CRISPY KNEADING & POST-BURST KNEADING (流心咸鸭蛋 / 猫猫爪 / 草莓挞 / 爆后星空球)
      this._deformSoftBody(ptr.x, ptr.y, ptr.vx, ptr.vy, 1.0);
      this._applyCrispFracture(curUV.nx, curUV.ny, ptr.vx, ptr.vy, 0.32 + Math.min(0.65, moveDist * 0.032));

      // Smudge/swirl molten inner core wherever shell is cracked/exposed!
      if (Math.abs(curUV.nx) < 0.96 && Math.abs(curUV.ny) < 0.96) {
        this._smudgeInnerTexture(prevUV.u, prevUV.v, curUV.u, curUV.v, 0.095, false);
      }
    }

    // Stamp hairline Voronoi crack directly onto outerWorkCanvas masked to toy silhouette!
    _markShardCracked(shard) {
      if (shard.state !== 'intact') return;
      shard.state = 'cracked';
      const S = this.texSize;
      const octx = this.outerWorkCtx;
      octx.save();
      octx.globalCompositeOperation = 'source-atop';
      octx.beginPath();
      for (let k = 0; k < shard.poly.length; k++) {
        const px = ((shard.poly[k].x + 1) * 0.5) * S;
        const py = ((shard.poly[k].y + 1) * 0.5) * S;
        if (k === 0) octx.moveTo(px, py);
        else octx.lineTo(px, py);
      }
      octx.closePath();
      octx.strokeStyle = this.currentToy && this.currentToy.mode === 'burst'
        ? 'rgba(255, 130, 238, 0.85)'
        : (this.texData.shellEdgeColor || 'rgba(255, 255, 255, 0.82)');
      octx.lineWidth = 1.8;
      octx.lineJoin = 'round';
      octx.stroke();
      octx.restore();
      this.outerTexDirty = true;
    }

    _applyCrispFracture(nx, ny, vx, vy, power) {
      const hitRadius = 0.28;
      const crackRadius = 0.44;
      for (let shard of this.shards) {
        if (shard.state === 'detached') {
          // Push already detached floating shards apart along the finger rub!
          const d = Math.hypot(shard.cx - nx, shard.cy - ny);
          if (d < 0.36) {
            const w = (1 - d / 0.36);
            const pushOutX = (shard.cx - nx) * 32 * w;
            const pushOutY = (shard.cy - ny) * 32 * w;
            shard.driftVX += (vx * 0.65 + pushOutX) * w;
            shard.driftVY += (vy * 0.65 + pushOutY) * w;
            shard.angVel += ((vx * (shard.cy - ny) - vy * (shard.cx - nx)) * 0.04) * w;
          }
          continue;
        }

        const d = Math.hypot(shard.cx - nx, shard.cy - ny);
        if (d < crackRadius) {
          const falloff = 1 - d / crackRadius;
          shard.stress += power * falloff * (d < hitRadius ? 1.35 : 0.55);
          if (shard.stress >= 0.95) {
            const impX = vx * 1.4 + (shard.cx - nx) * 65;
            const impY = vy * 1.4 + (shard.cy - ny) * 65;
            this._detachShard(shard, impX, impY);
          } else if (shard.stress >= 0.28 && shard.state === 'intact') {
            this._markShardCracked(shard);
            if (Math.random() < 0.35 && global.ASMRAudio) {
              if (this.currentToy && this.currentToy.filmCrispy) {
                global.ASMRAudio.playFilmCrinkle(0.38);
              } else {
                global.ASMRAudio.playCrack(0.32);
              }
            }
          }
        }
      }
    }

    // Visco-Plastic Soft-Body Mesh Force & Volume-Preserving Bulge!
    _deformSoftBody(px, py, vx, vy, plasticityScale = 1.0) {
      const influenceR = this.toyRadius * 0.62;
      const invR2 = 1 / (influenceR * influenceR);
      const maxRestOffset = this.toyRadius * 0.52;

      for (let i = 0; i < this.numVerts; i++) {
        const dx = this.posX[i] - px;
        const dy = this.posY[i] - py;
        const d2 = dx * dx + dy * dy;
        if (d2 > influenceR * influenceR * 1.4) continue;

        const w = Math.exp(-d2 * invR2 * 1.35);
        // Advect along finger drag + outward squish bulge!
        const dist = Math.sqrt(d2) + 1e-4;
        const bulge = w * (1 - w * 0.55) * Math.hypot(vx, vy) * 0.28;
        const fx = vx * w * 0.88 + (dx / dist) * bulge;
        const fy = vy * w * 0.88 + (dy / dist) * bulge;

        this.posX[i] += fx * 0.52;
        this.posY[i] += fy * 0.52;
        this.velX[i] += fx * 9.5;
        this.velY[i] += fy * 9.5;

        // Visco-plastic creep so kneaded dough stays organically smeared like real slime/mochi!
        const plastic = 0.22 * plasticityScale * w;
        const origWX = this.centerX + (this.origU[i] * 2 - 1) * this.toyRadius;
        const origWY = this.centerY + (this.origV[i] * 2 - 1) * this.toyRadius;

        this.restX[i] = clamp(this.restX[i] + fx * plastic, origWX - maxRestOffset, origWX + maxRestOffset);
        this.restY[i] = clamp(this.restY[i] + fy * plastic, origWY - maxRestOffset, origWY + maxRestOffset);
      }
    }

    // --- Main 60 FPS Simulation & Render Loop ---
    _loop(now) {
      const dt = Math.min(0.033, (now - this._lastTime) / 1000);
      this._lastTime = now;

      this._stepPhysics(dt);
      this._render();

      this._raf = requestAnimationFrame((t) => this._loop(t));
    }

    _stepPhysics(dt) {
      if (!this.currentToy) return;

      // Drop-in bouncy spawn animation
      if (this.spawnAnim < 1.0) {
        this.spawnAnim = Math.min(1.0, this.spawnAnim + dt * 3.8);
      }

      if (this.shakeMag > 0.05) {
        this.shakeMag *= Math.pow(0.02, dt);
      } else {
        this.shakeMag = 0;
      }

      // Active pointer hold effects (indentation, burst pressure charging, continuous squish audio)
      let totalPointerSpeed = 0;
      const dentR = this.toyRadius * 0.42;

      for (let i = 0; i < this.numVerts; i++) {
        this.dent[i] *= Math.pow(0.04, dt);
      }

      if (this.pointers.size > 0) {
        for (let ptr of this.pointers.values()) {
          const spd = Math.hypot(ptr.vx, ptr.vy);
          totalPointerSpeed += spd;
          ptr.vx *= 0.6;
          ptr.vy *= 0.6;

          // Apply soft fingertip indentation & subtle outward pressure squish while holding
          for (let i = 0; i < this.numVerts; i++) {
            const dx = this.posX[i] - ptr.x;
            const dy = this.posY[i] - ptr.y;
            const d = Math.hypot(dx, dy);
            if (d < dentR) {
              const w = 1 - d / dentR;
              this.dent[i] = Math.max(this.dent[i], w * w);
              if (this.currentToy.mode !== 'peel' || !ptr.grabbedPeel) {
                const push = w * (1 - w) * 115 * dt;
                this.velX[i] += (dx / (d + 1)) * push;
                this.velY[i] += (dy / (d + 1)) * push;
              }
            }
          }
        }

        // Charge burst pressure when holding down on a burst toy!
        if (this.currentToy.mode === 'burst' && !this.hasBurst) {
          const boost = this.pointers.size > 1 ? 2.5 : 1.75;
          this.burstPressure = clamp(this.burstPressure + dt * boost, 0, 1.05);
          if (global.ASMRAudio) {
            global.ASMRAudio.updateBurstPressure(this.burstPressure);
          }

          // Pre-burst subsurface hairline cracks at > 55% pressure
          if (this.burstPressure > 0.55) {
            for (let shard of this.shards) {
              if (shard.state === 'intact') {
                const d = Math.hypot(shard.cx - this.burstTarget.x, shard.cy - this.burstTarget.y);
                if (d < this.burstPressure * 0.65) {
                  this._markShardCracked(shard);
                }
              }
            }
          }

          if (this.burstPressure >= 1.0) {
            this._triggerBurst(this.burstTarget.x, this.burstTarget.y);
          }
        }

        // Continuous wet slime ASMR sound
        if (global.ASMRAudio) {
          const wetness = this.currentToy.wetness || 0.7;
          const isGrabbingPeel = Array.from(this.pointers.values()).some((p) => p.grabbedPeel);
          if (!isGrabbingPeel) {
            global.ASMRAudio.updateSquish(clamp(totalPointerSpeed / 24, 0, 1), wetness);
          }
        }
      } else if (this.currentToy.mode === 'burst' && !this.hasBurst && this.burstPressure > 0) {
        this.burstPressure = Math.max(0, this.burstPressure - dt * 1.8);
        if (global.ASMRAudio) global.ASMRAudio.updateBurstPressure(this.burstPressure);
      }

      // Spring-damper integration + neighbor Laplacian smoothing on soft-body mesh
      const isGummyTray = this.currentToy && this.currentToy.mode === 'pop_tray';
      const isFilmBouncy = this.currentToy && this.currentToy.filmCrispy;
      const springK = isGummyTray ? 124 : (isFilmBouncy ? 112 : 95);
      const damp = isGummyTray ? 9.0 : (isFilmBouncy ? 10.2 : 12.5);
      const N = this.gridN;

      // Smooth plastic rest grid slightly so triangles never self-fold!
      for (let j = 1; j < N - 1; j++) {
        for (let i = 1; i < N - 1; i++) {
          const idx = j * N + i;
          const avgX = 0.25 * (this.restX[idx - 1] + this.restX[idx + 1] + this.restX[idx - N] + this.restX[idx + N]);
          const avgY = 0.25 * (this.restY[idx - 1] + this.restY[idx + 1] + this.restY[idx - N] + this.restY[idx + N]);
          // Wait: offset average preserves grid spacing automatically!
          this.restX[idx] = lerp(this.restX[idx], avgX, 0.06);
          this.restY[idx] = lerp(this.restY[idx], avgY, 0.06);
        }
      }

      const margin = 18;
      for (let i = 0; i < this.numVerts; i++) {
        const ax = (this.restX[i] - this.posX[i]) * springK - this.velX[i] * damp;
        const ay = (this.restY[i] - this.posY[i]) * springK - this.velY[i] * damp;
        this.velX[i] += ax * dt;
        this.velY[i] += ay * dt;
        this.posX[i] = clamp(this.posX[i] + this.velX[i] * dt, -margin, this.width + margin);
        this.posY[i] = clamp(this.posY[i] + this.velY[i] * dt, -margin, this.height + margin);
      }

      // Update detached shards' viscous drift on top of dough
      const maxDrift = this.toyRadius * 0.28;
      for (let shard of this.shards) {
        if (shard.state !== 'detached') continue;
        shard.driftX = clamp(shard.driftX + shard.driftVX * dt, -maxDrift, maxDrift);
        shard.driftY = clamp(shard.driftY + shard.driftVY * dt, -maxDrift, maxDrift);
        shard.driftVX *= Math.pow(0.015, dt);
        shard.driftVY *= Math.pow(0.015, dt);
        shard.angle = clamp(shard.angle + shard.angVel * dt, -0.75, 0.75);
        shard.angVel *= Math.pow(0.015, dt);
      }

      // Update discarded peeled mandarin rinds landing on parchment paper
      for (let dp of this.discardedPeels) {
        if (dp.progress < 1) {
          dp.progress = Math.min(1, dp.progress + dt * 5.2);
          const ease = 1 - Math.pow(1 - dp.progress, 3);
          dp.curX = lerp(dp.x, dp.tx, ease);
          dp.curY = lerp(dp.y, dp.ty, ease);
          dp.curRot = lerp(dp.rot, dp.tRot, ease);
        }
      }

      // Update flying crumbs settling onto parchment paper
      for (let c of this.crumbs) {
        c.x = clamp(c.x + c.vx * dt, 10, this.width - 10);
        c.y = clamp(c.y + c.vy * dt, 10, this.height - 10);
        c.vx *= Math.pow(0.004, dt);
        c.vy *= Math.pow(0.004, dt);
        c.rot += c.vRot * dt;
        c.vRot *= Math.pow(0.004, dt);
      }
    }

    _render() {
      if (!this.currentToy || !this.texData) return;

      // Sync dirty offscreen canvases to WebGL textures
      if (this.innerTexDirty) {
        this._uploadGLTexture(this.innerGLTex, this.innerWorkCanvas);
        this.innerTexDirty = false;
      }
      if (this.outerTexDirty) {
        this._uploadGLTexture(this.outerGLTex, this.outerWorkCanvas);
        this.outerTexDirty = false;
      }

      // Spawn elastic scale + burst tension quiver
      let animScale = 1.0;
      if (this.spawnAnim < 1.0) {
        const t = this.spawnAnim;
        animScale = 1 - Math.pow(1 - t, 3) * Math.cos(t * Math.PI * 2.2) * 0.25;
      }
      let jitterX = 0, jitterY = 0;
      if (this.burstPressure > 0.1 && !this.hasBurst) {
        const q = this.burstPressure * this.burstPressure * 4.5;
        jitterX += (Math.random() - 0.5) * q;
        jitterY += (Math.random() - 0.5) * q;
        animScale *= (1 + this.burstPressure * 0.065);
      }
      if (this.shakeMag > 0.1) {
        jitterX += (Math.random() - 0.5) * this.shakeMag;
        jitterY += (Math.random() - 0.5) * this.shakeMag;
      }

      // 1) WebGL Deformable Soft-Body Render
      this._renderWebGL(animScale, jitterX, jitterY);

      // 2) High-DPI 2D Overlay: Cracks, Floating 3D Shards, Peeling Rinds & Crumbs!
      this._renderOverlay2D(animScale, jitterX, jitterY);
    }

    _renderWebGL(animScale, jitterX, jitterY) {
      const gl = this.gl;
      if (!gl) return;

      gl.viewport(0, 0, this.glCanvas.width, this.glCanvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      const N = this.gridN;
      const restCell = (2 * this.toyRadius) / (N - 1);
      const vd = this.vertData;

      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          const idx = j * N + i;
          const iR = Math.min(N - 1, i + 1);
          const jD = Math.min(N - 1, j + 1);
          const dx = this.posX[j * N + iR] - this.posX[idx];
          const dy = this.posY[jD * N + i] - this.posY[idx];
          const strain = ((Math.abs(dx) + Math.abs(dy)) / (2 * restCell)) - 1.0;

          const wx = this.centerX + (this.posX[idx] - this.centerX) * animScale + jitterX;
          const wy = this.centerY + (this.posY[idx] - this.centerY) * animScale + jitterY;

          const base = idx * 6;
          vd[base] = wx * this.dpr;
          vd[base + 1] = wy * this.dpr;
          vd[base + 2] = this.origU[idx];
          vd[base + 3] = this.origV[idx];
          vd[base + 4] = this.dent[idx];
          vd[base + 5] = strain;
        }
      }

      gl.useProgram(this.glProg);
      gl.uniform2f(this.uRes, this.glCanvas.width, this.glCanvas.height);
      gl.uniform1f(this.uBurstGlow, this.hasBurst ? 0.0 : this.burstPressure);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.innerGLTex);
      gl.uniform1i(this.uInner, 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.outerGLTex);
      gl.uniform1i(this.uOuter, 1);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.vertBuf);
      gl.bufferData(gl.ARRAY_BUFFER, vd, gl.DYNAMIC_DRAW);

      const stride = 24;
      gl.enableVertexAttribArray(this.aPos);
      gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, stride, 0);
      gl.enableVertexAttribArray(this.aUV);
      gl.vertexAttribPointer(this.aUV, 2, gl.FLOAT, false, stride, 8);
      gl.enableVertexAttribArray(this.aDent);
      gl.vertexAttribPointer(this.aDent, 1, gl.FLOAT, false, stride, 16);
      gl.enableVertexAttribArray(this.aStrain);
      gl.vertexAttribPointer(this.aStrain, 1, gl.FLOAT, false, stride, 20);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);

      // Pass 0: Soft contact shadow cast onto the parchment baking paper!
      for (let idx = 0; idx < this.numVerts; idx++) {
        vd[idx * 6] += 7 * this.dpr;
        vd[idx * 6 + 1] += 13 * this.dpr;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, vd);
      gl.uniform1f(this.uPass, 0.0);
      gl.drawElements(gl.TRIANGLES, this.numIndices, gl.UNSIGNED_SHORT, 0);

      // Pass 1: Actual deformable squishy body + live 3D wet highlights
      for (let idx = 0; idx < this.numVerts; idx++) {
        vd[idx * 6] -= 7 * this.dpr;
        vd[idx * 6 + 1] -= 13 * this.dpr;
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, vd);
      gl.uniform1f(this.uPass, 1.0);
      gl.drawElements(gl.TRIANGLES, this.numIndices, gl.UNSIGNED_SHORT, 0);
    }

    _renderOverlay2D(animScale, jitterX, jitterY) {
      const ctx = this.ctx;
      ctx.save();
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, this.width, this.height);

      const texToWorldScale = ((2 * this.toyRadius) / this.texSize) * animScale;

      // 1) Draw scattered crumbs & juice droplets on the parchment baking paper
      for (let c of this.crumbs) {
        ctx.save();
        ctx.translate(c.x, c.y);
        ctx.rotate(c.rot);
        if (c.isJuice) {
          ctx.fillStyle = c.color;
          ctx.beginPath();
          ctx.arc(0, 0, c.size, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.65)';
          ctx.beginPath();
          ctx.arc(-c.size * 0.3, -c.size * 0.3, c.size * 0.28, 0, Math.PI * 2);
          ctx.fill();
        } else {
          // Drop shadow on parchment
          ctx.fillStyle = 'rgba(60, 45, 30, 0.16)';
          ctx.beginPath();
          for (let k = 0; k < c.pts.length; k++) {
            if (k === 0) ctx.moveTo(c.pts[k].x + 1.2, c.pts[k].y + 1.8);
            else ctx.lineTo(c.pts[k].x + 1.2, c.pts[k].y + 1.8);
          }
          ctx.closePath();
          ctx.fill();

          ctx.fillStyle = c.color;
          ctx.beginPath();
          for (let k = 0; k < c.pts.length; k++) {
            if (k === 0) ctx.moveTo(c.pts[k].x, c.pts[k].y);
            else ctx.lineTo(c.pts[k].x, c.pts[k].y);
          }
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      }

      // 2) Draw active peeling curls on still-attached pieces (hairline cracks are now masked cleanly on outerWorkCanvas!)
      const isPeelMode = this.currentToy.mode === 'peel';
      if (isPeelMode) {
        for (let shard of this.shards) {
          if (shard.state === 'peeling' && shard.peelProgress > 0.03) {
            this._drawActivePeelCurl(ctx, shard, animScale);
          }
        }
      }

      // 3) Draw detached floating crispy shards riding on the deformed visco-plastic dough!
      if (!isPeelMode) {
        for (let shard of this.shards) {
          if (shard.state !== 'detached' || !shard.sprite) continue;
          const mp = this.sampleMeshAtUV(shard.u, shard.v);
          const wx = this.centerX + (mp.x - this.centerX) * animScale + shard.driftX + jitterX;
          const wy = this.centerY + (mp.y - this.centerY) * animScale + shard.driftY + jitterY;

          ctx.save();
          ctx.translate(wx, wy);
          ctx.rotate(mp.angle + shard.angle);
          const sc = texToWorldScale * clamp(mp.scale, 0.84, 1.18);
          ctx.scale(sc, sc);

          // Crisp drop shadow onto soft filling below
          ctx.shadowColor = 'rgba(38, 24, 16, 0.26)';
          ctx.shadowBlur = 4;
          ctx.shadowOffsetX = 1.5;
          ctx.shadowOffsetY = 2.5;

          ctx.drawImage(shard.sprite, shard.spriteOffX, shard.spriteOffY);
          ctx.restore();
        }
      }

      // 4) Draw torn-off 耙耙柑 citrus peel chunks resting flipped on the parchment paper!
      for (let dp of this.discardedPeels) {
        this._drawDiscardedPeelChunk(ctx, dp, texToWorldScale);
      }

      ctx.restore();
    }

    // Visualizes a 耙耙柑 peel patch curling back to show creamy-white citrus pith while being pulled!
    _drawActivePeelCurl(ctx, shard, animScale) {
      const mp = this.sampleMeshAtUV(shard.u, shard.v);
      const p = shard.peelProgress;
      const pullLen = Math.hypot(shard.peelDirX, shard.peelDirY) || 1;
      const dx = shard.peelDirX / pullLen;
      const dy = shard.peelDirY / pullLen;

      ctx.save();
      ctx.beginPath();
      for (let k = 0; k < shard.poly.length; k++) {
        const u = (shard.poly[k].x + 1) * 0.5;
        const v = (shard.poly[k].y + 1) * 0.5;
        const pt = this.sampleMeshAtUV(u, v);
        const wx = this.centerX + (pt.x - this.centerX) * animScale + dx * p * 22;
        const wy = this.centerY + (pt.y - this.centerY) * animScale + dy * p * 22;
        if (k === 0) ctx.moveTo(wx, wy);
        else ctx.lineTo(wx, wy);
      }
      ctx.closePath();

      ctx.shadowColor = 'rgba(45, 25, 10, 0.34)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetX = dx * 5;
      ctx.shadowOffsetY = dy * 6;

      // Creamy spongy white citrus pith underside (#f6ebd5) with warm orange rind rim
      const grad = ctx.createLinearGradient(
        mp.x - dx * 18, mp.y - dy * 18,
        mp.x + dx * 28, mp.y + dy * 28
      );
      grad.addColorStop(0, '#f38c22');
      grad.addColorStop(0.35, '#f6ecda');
      grad.addColorStop(1, '#e7d5b8');
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 2.2;
      ctx.strokeStyle = '#ef7d1a';
      ctx.stroke();
      ctx.restore();
    }

    // Draws a torn orange peel piece lying pith-side-up on the parchment paper (just like 00:04.667!)
    _drawDiscardedPeelChunk(ctx, dp, texToWorldScale) {
      const shard = dp.shard;
      const x = dp.curX !== undefined ? dp.curX : dp.tx;
      const y = dp.curY !== undefined ? dp.curY : dp.ty;
      const rot = dp.curRot !== undefined ? dp.curRot : dp.tRot;

      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      const sc = this.toyRadius * 0.92;

      ctx.beginPath();
      for (let k = 0; k < shard.poly.length; k++) {
        const px = (shard.poly[k].x - shard.cx) * sc;
        const py = (shard.poly[k].y - shard.cy) * sc;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();

      ctx.shadowColor = 'rgba(55, 38, 22, 0.24)';
      ctx.shadowBlur = 9;
      ctx.shadowOffsetX = 3;
      ctx.shadowOffsetY = 5;

      // Spongy white/tan citrus pith interior with subtle mottled shading + orange rind border
      const grad = ctx.createRadialGradient(-4, -4, 3, 0, 0, 38);
      grad.addColorStop(0, '#fbf4e6');
      grad.addColorStop(0.68, '#ead7b9');
      grad.addColorStop(1, '#d8bc94');
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 2.8;
      ctx.strokeStyle = '#eb7c1e';
      ctx.stroke();

      // Tiny fibrous pith dimples inside the torn peel
      ctx.fillStyle = 'rgba(185, 145, 98, 0.28)';
      for (let d = 0; d < 5; d++) {
        const ox = Math.cos(d * 1.9 + shard.id) * 9;
        const oy = Math.sin(d * 2.3 + shard.id) * 8;
        ctx.beginPath();
        ctx.arc(ox, oy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  global.SquishyStage = SquishyStage;
})(window);
