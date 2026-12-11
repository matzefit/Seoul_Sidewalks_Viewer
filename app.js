// Seoul sidewalks viewer: point clouds of the walked sidewalks, the ground coloured by its slopes, obstacles, kerbs,
// clear width and the 5 m checks, over an outline map (OpenStreetMap buildings and streets) and Seoul's register of road marks. Data: ./data
// (scripts/web_viewer_build.py; roadmarks.json from scripts/tgis_marks.py viewer).
import * as THREE from 'three';
import { MapControls } from 'three/addons/controls/MapControls.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';

const DATA = './data/';
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const MOBILE = matchMedia('(max-width: 720px)').matches;
const BUDGET = MOBILE ? 4e6 : 16e6;               // points of full-resolution tiles held at once
const ABOVE = 0, GROUND = 1, WALK = 2, TACT = 3, KERB = 4, OBST = 5;
const NAMES = ['Above the ground (facade, tree, car)', 'Ground (road, or beyond the walk)', 'Walking surface',
  'Tactile paving or yellow marking', 'Kerb', 'Obstacle'];
const PAL = ['#D4E2EF', '#93B4D5', '#4D81B8', '#EE9A55', '#B8430E'];      // as the area C slope maps
const VCOL = { pass: '#8CC5A2', 'too close': '#F2C14E', fail: '#D9534F', 'no data': '#6E6E73' };
const BLIND = '#35D0E6';
// clear width: the slope maps' blues from 1.2 m up (widest = lightest), oranges below, grey where it is not known
const WPAL = ['#B8430E', '#EE9A55', '#4D81B8', '#93B4D5', '#D4E2EF'], WUNK = '#7C828C', WIDTH = 6;
const MAPCOL = { ground: '#191c21', streets: ['#3b424c', '#2f353e', '#2a2f37'], building: '#2c3139', edge: '#4b535f' };
const LABS = { 1: ['manhole cover', '#2B7BD8'], 2: ['drain grate', '#2B7BD8'], 4: ['bollard', '#7B4FD6'],
  5: ['stairs', '#3BA55C'], 6: ['crack', '#E0309A'] };
// SAM 3 layers (scripts/sam3_layers.py): the prompt index per point; each theme colours some of them, the rest grey
const S3 = ['sidewalk', 'road', 'crosswalk', 'bicycle lane', 'utility pole', 'tree trunk', 'planter', 'car',
  'parked motorcycle', 'bicycle', 'electric scooter', 'trash bag', 'construction barrier', 'tactile warning paving',
  'tactile paving with raised lines', 'tactile paving with raised dots', 'awning', 'hanging sign', 'step'];
const THEMES = {
  3: { name: 'Sidewalk zones', note: 'Where the sidewalk ends and the road, a crossing or a bicycle lane begins.',
    keys: [['sidewalk', '#4C9BE8', [0]], ['road', '#D9A441', [1]], ['crosswalk', '#F2F3F5', [2]],
      ['bicycle lane', '#B15DD6', [3]], ['tactile paving', '#F2C200', [13, 14, 15]], ['step', '#E0309A', [18]]] },
  4: { name: 'What narrows the path', note: 'Fixed in place, or moved easily.',
    keys: [['pole', '#2BB3C0', [4]], ['tree trunk', '#9C7A4E', [5]], ['planter', '#3BA55C', [6]],
      ['car', '#D9534F', [7]], ['motorcycle, scooter, bicycle', '#F28E2B', [8, 9, 10]],
      ['rubbish, barrier', '#F2C14E', [11, 12]], ['awning, hanging sign', '#9B7BEA', [16, 17]]] },
  5: { name: 'Tactile paving', note: 'Guide strips (raised lines) and warning pads (raised dots).',
    keys: [['raised lines (guide strip)', '#F2C200', [14]], ['raised dots (warning pad)', '#E8743B', [15]],
      ['tactile, type not told', '#E9DFA6', [13]], ['crosswalk', '#F2F3F5', [2]]] },
};
// Seoul's register of painted road marks (data/roadmarks.json, scripts/tgis_marks.py viewer): drawn over everything
const MK = { cross: '#F28E2B', stop: '#7FD8FF', centre: '#F5D547', line: '#5B8DEF', text: '#E15759', post: '#C77DFF' };
const SHOW = ['obst', 'kerb', 'tact', 'lab', 'sec', 'blind', 'above', 'osm', 'bld', 'marks'];
window.__viewer = { ready: false, loading: 0, fine: 0 };

// ---------------------------------------------------------------- loading
async function fetchBuf(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  const buf = await r.arrayBuffer();
  const h = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (h[0] !== 0x1f || h[1] !== 0x8b) return buf;     // already decoded by the host
  const s = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(s).arrayBuffer();
}

/** one block of points, sorted along a Z curve. Per axis the difference to the point before (zigzag; low bytes, then
 * high bytes); green, red - green, blue - green as differences too; then uint8 class, int8 cross slope, int8 running
 * grade (0.1 %), uint8 label, uint8 SAM 3 layer (index into S3, 255 = none), uint8 part (index into IDX.stretches).
 * Written by web_viewer_build.py pack() */
function decode(buf, n) {
  const a = new Uint8Array(buf), d = { n, pos: new Uint16Array(3 * n), rgb: new Uint8Array(3 * n) };
  for (let k = 0; k < 3; k++) {
    const lo = 2 * k * n, hi = lo + n;
    for (let i = 0, v = 0, j = k; i < n; i++, j += 3) {
      const z = a[lo + i] | (a[hi + i] << 8);
      v = (v + ((z >>> 1) ^ -(z & 1))) & 0xffff;
      d.pos[j] = v;
    }
  }
  let o = 6 * n;
  for (let i = 0, g = 0, r = 0, b = 0, j = 0; i < n; i++, j += 3) {
    g = (g + a[o + i]) & 255; r = (r + a[o + n + i]) & 255; b = (b + a[o + 2 * n + i]) & 255;
    d.rgb[j] = (r + g) & 255; d.rgb[j + 1] = g; d.rgb[j + 2] = (b + g) & 255;
  }
  o += 3 * n;
  d.cls = new Uint8Array(buf, o, n); o += n;
  d.cross = new Int8Array(buf, o, n); o += n;
  d.run = new Int8Array(buf, o, n); o += n;
  d.lab = new Uint8Array(buf, o, n); o += n;
  d.th = new Uint8Array(buf, o, n); o += n;
  d.st = new Uint8Array(buf, o, n);
  return d;
}

// ---------------------------------------------------------------- scene
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
$('stage').appendChild(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color('#121418');
const camera = new THREE.PerspectiveCamera(50, innerWidth / innerHeight, 0.05, 6000);
camera.up.set(0, 0, 1);
const controls = new MapControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.12;
controls.zoomToCursor = true;
controls.maxPolarAngle = Math.PI * 0.495;
controls.minDistance = 1.0;
controls.maxDistance = 2500;

// which parts are shown: one texel per part, shared by both materials
const showData = new Uint8Array(256 * 4).fill(255);
const showTex = new THREE.DataTexture(showData, 256, 1, THREE.RGBAFormat);
showTex.needsUpdate = true;
const srgbVec = (h) => { const n = parseInt(h.slice(1), 16); return new THREE.Vector3((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255); };
const uniforms = () => ({
  uProj: { value: 1000 }, uSizeMul: { value: 1 }, uSizes: { value: new THREE.Vector3(0.05, 0.022, 0.032) }, uMode: { value: 0 },
  uObst: { value: 0 }, uKerb: { value: 0 }, uTact: { value: 0 }, uLab: { value: 0 }, uAbove: { value: 1 },
  uPal: { value: PAL.map(srgbVec) }, uEdgeX: { value: [1, 2, 4, 6] }, uEdgeR: { value: [2, 4, 100 / 18, 8] },
  uLabCol: { value: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => srgbVec(LABS[i] ? LABS[i][1] : '#000000')) },
  uTheme: { value: Array.from({ length: 20 }, () => new THREE.Vector4(0, 0, 0, 0)) },
  uWPal: { value: WPAL.map(srgbVec) }, uWUnk: { value: srgbVec(WUNK) }, uEdgeW: { value: [0.9, 1.2, 2, 3] },
  uShow: { value: showTex },
});
function themeLUT(m) {
  const lut = Array.from({ length: 20 }, () => new THREE.Vector4(0, 0, 0, 0));
  if (THEMES[m]) for (const [, col, ids] of THEMES[m].keys) for (const i of ids) { const v = srgbVec(col); lut[i].set(v.x, v.y, v.z, 1); }
  return lut;
}
const VERT = /* glsl */`
attribute vec3 rgb; attribute float cls; attribute float xs; attribute float rg; attribute float lab; attribute float th; attribute float wz; attribute float st;
uniform sampler2D uShow;
uniform vec3 uSizes; uniform float uProj, uSizeMul, uObst, uKerb, uTact, uLab, uAbove; uniform int uMode;
uniform vec3 uPal[5]; uniform float uEdgeX[4]; uniform float uEdgeR[4]; uniform vec3 uLabCol[8]; uniform vec4 uTheme[20];
uniform vec3 uWPal[5]; uniform vec3 uWUnk; uniform float uEdgeW[4];
varying vec3 vCol;
void main() {
  if (texture2D(uShow, vec2((st + 0.5) / 256.0, 0.5)).r < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vCol = vec3(0.0); return; }
  float size = cls < 0.5 ? uSizes.x : (cls > 4.5 ? uSizes.z : uSizes.y);
  vec3 c = rgb;
  bool walk = cls > 1.5 && cls < 3.5;
  float hi = 1.0;
  if (uMode == 6) {
    if (cls > 0.5 && cls < 4.5 && wz > 99.5) c = uWUnk;
    else if (cls > 0.5 && cls < 4.5 && wz > 0.5) {
      float w = wz * 0.1 + 0.01;
      c = uWPal[0];
      for (int i = 0; i < 4; i++) { if (w >= uEdgeW[i]) c = uWPal[i + 1]; }
    } else { float l = dot(c, vec3(0.299, 0.587, 0.114)); c = mix(c, vec3(l), 0.75) * 0.4 + 0.03; }
  } else if (uMode >= 3) {
    int ti = int(th + 0.5);
    if (ti < 20 && uTheme[ti].a > 0.5) { c = uTheme[ti].rgb; hi = cls < 0.5 ? 1.0 : 1.15; }
    else { float l = dot(c, vec3(0.299, 0.587, 0.114)); c = mix(c, vec3(l), 0.75) * 0.5 + 0.04; }
  } else if (uMode > 0) {
    float v = uMode == 1 ? xs : rg;
    if (walk && v > -127.5) {
      float a = abs(v) * 0.1;
      int k = 0;
      for (int i = 0; i < 4; i++) { float e = uMode == 1 ? uEdgeX[i] : uEdgeR[i]; if (a >= e) k = i + 1; }
      c = uPal[0];
      for (int i = 1; i < 5; i++) { if (k == i) c = uPal[i]; }
    } else {
      float l = dot(c, vec3(0.299, 0.587, 0.114));
      c = mix(c, vec3(l), 0.75) * 0.55 + 0.04;
    }
  }
  if (uLab > 0.5 && lab < 254.5) {
    int li = int(lab + 0.5);
    if (li == 1 || li == 2 || li == 4 || li == 5 || li == 6) { c = uLabCol[li]; hi = 1.4; }
  }
  if (uTact > 0.5 && cls > 2.5 && cls < 3.5) { c = vec3(0.949, 0.761, 0.0); hi = 1.2; }
  if (uKerb > 0.5 && cls > 3.5 && cls < 4.5) { c = vec3(0.878, 0.482, 0.224); hi = 1.5; }
  if (uObst > 0.5 && cls > 4.5) { c = vec3(0.784, 0.216, 0.494); hi = 1.3; }
  vCol = c;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_PointSize = clamp(size * hi * uSizeMul * uProj / -mv.z, 1.0, 40.0);
  if (uAbove < 0.5 && cls < 0.5) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; }
}`;
const FRAG = /* glsl */`
varying vec3 vCol;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  if (dot(q, q) > 1.0) discard;
  gl_FragColor = vec4(vCol, 1.0);
}`;
const matFine = new THREE.ShaderMaterial({ uniforms: uniforms(), vertexShader: VERT, fragmentShader: FRAG });
const matCoarse = new THREE.ShaderMaterial({ uniforms: uniforms(), vertexShader: VERT, fragmentShader: FRAG });
matCoarse.uniforms.uSizeMul.value = 10.0;
const mats = [matFine, matCoarse];
const setU = (k, v) => mats.forEach((m) => { m.uniforms[k].value = v; });

function points(d, t, coarse) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(d.pos, 3));
  g.setAttribute('rgb', new THREE.BufferAttribute(d.rgb, 3, true));
  g.setAttribute('cls', new THREE.BufferAttribute(d.cls, 1));
  g.setAttribute('xs', new THREE.BufferAttribute(d.cross, 1));
  g.setAttribute('rg', new THREE.BufferAttribute(d.run, 1));
  g.setAttribute('lab', new THREE.BufferAttribute(d.lab, 1));
  g.setAttribute('th', new THREE.BufferAttribute(d.th, 1));
  g.setAttribute('st', new THREE.BufferAttribute(d.st, 1));
  d.wz = new Uint8Array(d.n);
  widthOf(d, t);
  g.setAttribute('wz', new THREE.BufferAttribute(d.wz, 1));
  const p = new THREE.Points(g, coarse ? matCoarse : matFine);
  p.position.set(t.origin[0], t.origin[1], t.origin[2]);
  p.scale.setScalar(t.scale);
  p.userData = { t, d, coarse };
  p.updateMatrixWorld();
  return p;
}

// ---------------------------------------------------------------- clear ground: a 0.1 m raster per tile, loaded when first shown
let ZONE = null, zoneLoading = false;
function widthOf(d, t) {
  if (!ZONE || t.zone === undefined) return;
  const n = IDX.zone.side, o = t.zone * n * n, c = IDX.zone.cell, x0 = t.origin[0] - t.i * IDX.tile_size, y0 = t.origin[1] - t.j * IDX.tile_size;
  for (let i = 0, k = 0; i < d.n; i++, k += 3) {
    const u = Math.min(n - 1, Math.max(0, Math.floor((x0 + d.pos[k] * t.scale) / c))), v = Math.min(n - 1, Math.max(0, Math.floor((y0 + d.pos[k + 1] * t.scale) / c)));
    d.wz[i] = ZONE[o + v * n + u];
  }
}
async function loadZone() {
  if (ZONE || zoneLoading || !IDX.zone) return;
  zoneLoading = true;
  try { ZONE = new Uint8Array(await fetchBuf(DATA + IDX.zone.file)); } catch (e) { console.error(e); zoneLoading = false; return; }
  for (const t of tiles) for (const p of [t.coarse, t.fine]) if (p) { widthOf(p.userData.d, t); p.geometry.attributes.wz.needsUpdate = true; }
}

// ---------------------------------------------------------------- state
let IDX, TER, tiles = [];
const state = { mode: 0, obst: false, kerb: false, tact: false, lab: false, sec: true, blind: false, above: true, osm: true, bld: true, marks: false };
const groups = { sec: new THREE.Group(), osm: new THREE.Group(), mark: new THREE.Group(), marks: new THREE.Group(), blind: new THREE.Group(), bld: new THREE.Group() };
Object.values(groups).forEach((g) => scene.add(g));

function terrainZ(x, y) {
  const t = IDX.terrain;
  const fx = Math.min(Math.max((x - t.x0) / t.cell, 0), t.W - 1.001), fy = Math.min(Math.max((y - t.y0) / t.cell, 0), t.H - 1.001);
  const i = Math.floor(fx), j = Math.floor(fy), u = fx - i, v = fy - j;
  const z = (ii, jj) => TER[jj * t.W + ii];
  return (z(i, j) * (1 - u) + z(i + 1, j) * u) * (1 - v) + (z(i, j + 1) * (1 - u) + z(i + 1, j + 1) * u) * v;
}

// ---------------------------------------------------------------- outline basemap on a smooth surface under the ground
// Drawn first and without writing depth: it never hides a point.
function mapMesh(pos, idx, colour, order) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: colour, depthWrite: false, side: THREE.DoubleSide }));
  m.renderOrder = order;
  groups.osm.add(m);
}
function basemap() {
  const t = IDX.terrain, B = IDX.basemap, k = 2;               // ground: every 2nd node of the 2 m grid
  const nx = Math.floor((t.W - 1) / k) + 1, ny = Math.floor((t.H - 1) / k) + 1, pos = [], idx = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pos.push(t.x0 + i * k * t.cell, t.y0 + j * k * t.cell, TER[j * k * t.W + i * k]);
  for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) { const a = j * nx + i; idx.push(a, a + 1, a + nx, a + 1, a + nx + 1, a + nx); }
  mapMesh(pos, idx, MAPCOL.ground, -4);
  // streets: flat bands along OpenStreetMap's centre lines (widths for the drawing only)
  const half = [4.5, 2.5, 0.8];
  for (const kind of [2, 1, 0]) {
    const p = [], q = [];
    for (const r of B.roads) {
      if (r.k !== kind) continue;
      for (let i = 0; i + 3 < r.xy.length; i += 2) {
        const ax = r.xy[i], ay = r.xy[i + 1], bx = r.xy[i + 2], by = r.xy[i + 3];
        let dx = bx - ax, dy = by - ay; const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
        const h = half[kind], ex = dx * h * 0.5, ey = dy * h * 0.5;      // a little past each end: joins close
        const v = [[ax - ex - dy * h, ay - ey + dx * h], [ax - ex + dy * h, ay - ey - dx * h], [bx + ex - dy * h, by + ey + dx * h], [bx + ex + dy * h, by + ey - dx * h]];
        const o = p.length / 3;
        v.forEach(([x, y]) => p.push(x, y, terrainZ(x, y)));
        q.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
      }
    }
    mapMesh(p, q, MAPCOL.streets[kind], -3);
  }
  // buildings: filled outlines, edges drawn as lines
  const p = [], q = [], e = [];
  for (const b of B.buildings) {
    const pts = [];
    for (let i = 0; i + 1 < b.length; i += 2) pts.push(new THREE.Vector2(b[i], b[i + 1]));
    if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-6) pts.pop();
    if (pts.length < 3) continue;
    const o = p.length / 3;
    pts.forEach((v) => p.push(v.x, v.y, terrainZ(v.x, v.y)));
    for (const f of THREE.ShapeUtils.triangulateShape(pts, [])) q.push(o + f[0], o + f[1], o + f[2]);
    pts.forEach((v, i) => { const w = pts[(i + 1) % pts.length]; e.push(v.x, v.y, terrainZ(v.x, v.y), w.x, w.y, terrainZ(w.x, w.y)); });
  }
  mapMesh(p, q, MAPCOL.building, -2);
  const eg = new THREE.BufferGeometry();
  eg.setAttribute('position', new THREE.Float32BufferAttribute(e, 3));
  const el = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ color: MAPCOL.edge, depthWrite: false }));
  el.renderOrder = -1;
  groups.osm.add(el);
}

// ---------------------------------------------------------------- 3D buildings: outlines raised to OpenStreetMap's heights
// A backdrop: drawn before the points, hiding only each other; the depth is cleared after them, so no building ever
// covers a sidewalk. No recorded height: LOW m, darker.
const LOW = 6;
function buildings3d() {
  const B = IDX.basemap, H = B.building_heights;
  if (!H) return;
  const pos = [], col = [], line = [], put = (x, y, z, s) => { pos.push(x, y, z); col.push(0.044 * s, 0.052 * s, 0.066 * s); };
  B.buildings.forEach((b, k) => {
    const pts = [];
    for (let i = 0; i + 1 < b.length; i += 2) pts.push(new THREE.Vector2(b[i], b[i + 1]));
    if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-6) pts.pop();
    if (pts.length < 3) return;
    const zs = pts.map((v) => terrainZ(v.x, v.y)), lo = Math.min(...zs) - 0.3, hi = Math.max(...zs) + (H[k] || LOW), f = H[k] ? 1 : 0.72;
    for (const t of THREE.ShapeUtils.triangulateShape(pts, [])) t.forEach((i) => put(pts[i].x, pts[i].y, hi, 1.25 * f));
    pts.forEach((v, i) => {
      const w = pts[(i + 1) % pts.length], a = Math.atan2(w.y - v.y, w.x - v.x), s = (0.72 + 0.28 * Math.abs(Math.sin(a - 0.6))) * f;
      put(v.x, v.y, lo, s * 0.7); put(w.x, w.y, lo, s * 0.7); put(v.x, v.y, hi, s); put(v.x, v.y, hi, s); put(w.x, w.y, lo, s * 0.7); put(w.x, w.y, hi, s);
      line.push(v.x, v.y, hi, w.x, w.y, hi);
      if (H[k]) line.push(v.x, v.y, lo, v.x, v.y, hi);
    });
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 }));
  m.renderOrder = -0.6;
  const e = new THREE.BufferGeometry();
  e.setAttribute('position', new THREE.Float32BufferAttribute(line, 3));
  const l = new THREE.LineSegments(e, new THREE.LineBasicMaterial({ color: MAPCOL.edge }));
  l.renderOrder = -0.5;
  l.onAfterRender = (r) => r.clearDepth();
  groups.bld.add(m, l);
}

// ---------------------------------------------------------------- walks on and off
const hiddenWalks = new Set();                       // "A walk 19"
const walkOf = (id) => id.split(',')[0];
const shown = (id) => !hiddenWalks.has(walkOf(id));
function applyWalks() {
  IDX.stretches.forEach((s, i) => { showData[4 * i] = shown(s.id) ? 255 : 0; });
  showTex.needsUpdate = true;
  drawSections();
  if (blindData) drawBlind();
  document.querySelectorAll('#walks input[data-w]').forEach((c) => { c.checked = !hiddenWalks.has(c.dataset.w); });
  const n = new Set(IDX.stretches.map((s) => walkOf(s.id))).size;
  $('walksCount').textContent = hiddenWalks.size ? `${n - hiddenWalks.size} of ${n} shown` : `all ${n} shown`;
}
function walkList() {
  const W = new Map();
  for (const s of IDX.stretches) {
    const w = walkOf(s.id), q = W.get(w) || { m: 0, area: s.area, first: s };
    q.m += s.length_m; W.set(w, q);
  }
  const areas = [...new Set([...W.values()].map((q) => q.area))];
  $('walks').innerHTML = areas.map((ar) => `<div class="wh"><b>Area ${ar}</b><button data-all="${ar}">All</button><button data-none="${ar}">None</button></div>`
    + [...W].filter(([, q]) => q.area === ar).map(([w, q]) => `<div class="wr"><label class="row"><input type="checkbox" data-w="${w}" checked> ${w.replace('walk', 'walk')}
      <span class="wm">${Math.round(q.m)} m</span></label><button data-only="${w}" title="Hide all other walks">Only</button><button data-to="${w}" title="Go there">Go</button></div>`).join('')).join('');
  $('walks').onclick = (e) => {
    const d = e.target.dataset, inArea = (ar) => [...W].filter(([, q]) => q.area === ar).map(([w]) => w);
    if (d.all) inArea(d.all).forEach((w) => hiddenWalks.delete(w));
    else if (d.none) inArea(d.none).forEach((w) => hiddenWalks.add(w));
    else if (d.only) { [...W.keys()].forEach((w) => hiddenWalks.add(w)); hiddenWalks.delete(d.only); }
    else if (d.to) {
      const S = IDX.stretches.filter((s) => walkOf(s.id) === d.to && s.box), m = (f, k) => f(...S.map((x) => x.box[k]));
      chooseWalk(d.to);
      return goTo({ box: [m(Math.min, 0), m(Math.min, 1), m(Math.max, 2), m(Math.max, 3)], z: S[S.length >> 1].z });
    } else return undefined;
    return applyWalks();
  };
  $('walks').onchange = (e) => { const w = e.target.dataset.w; if (!w) return; if (e.target.checked) hiddenWalks.delete(w); else hiddenWalks.add(w); applyWalks(); };
}

// ---------------------------------------------------------------- overlays: 5 m checks
function quadStrip(segs, half, zoff) {
  // segs: [[a, b, colour]], each a flat quad half m either side of a->b, zoff above the ends
  const pos = new Float32Array(segs.length * 12), col = new Float32Array(segs.length * 12), idx = [];
  const c = new THREE.Color();
  segs.forEach(([a, b, h], k) => {
    let dx = b[0] - a[0], dy = b[1] - a[1];
    const L = Math.hypot(dx, dy) || 1; dx /= L; dy /= L;
    const nx = -dy * half, ny = dx * half;
    const v = [[a[0] + nx, a[1] + ny, a[2]], [a[0] - nx, a[1] - ny, a[2]], [b[0] + nx, b[1] + ny, b[2]], [b[0] - nx, b[1] - ny, b[2]]];
    c.setStyle(h);
    v.forEach((p, i) => { pos.set([p[0], p[1], p[2] + zoff], k * 12 + i * 3); col.set([c.r, c.g, c.b], k * 12 + i * 3); });
    const o = k * 4; idx.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  return new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
}

function drawSections() {
  groups.sec.children.slice().forEach((o) => { groups.sec.remove(o); o.geometry.dispose(); o.material.dispose(); });
  const pos = [], col = [], c = new THREE.Color();
  const list = IDX.sections.filter((s) => shown(s.s));
  if (!list.length) { secLine = null; return; }
  for (const s of list) {
    const p = s.path;
    c.setStyle(VCOL[s.verdict] || VCOL['no data']);
    for (let i = 0; i + 1 < p.length; i++) {
      pos.push(p[i][0], p[i][1], p[i][2] + 0.06, p[i + 1][0], p[i + 1][1], p[i + 1][2] + 0.06);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
    }
  }
  const g = new LineSegmentsGeometry();
  g.setPositions(pos);
  g.setColors(col);
  secLine = new LineMaterial({ linewidth: 4, vertexColors: true, worldUnits: false });
  secLine.resolution.set(innerWidth, innerHeight);
  groups.sec.add(new LineSegments2(g, secLine));
  const ticks = [];
  for (const s of list) {
    const [a, b] = s.path, dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    ticks.push([[a[0] - dy / L * 0.4, a[1] + dx / L * 0.4, a[2]], [a[0] + dy / L * 0.4, a[1] - dx / L * 0.4, a[2]], '#F2F3F5']);
  }
  groups.sec.add(quadStrip(ticks, 0.03, 0.06));
}
let secLine = null;

// ---------------------------------------------------------------- blind spots: loaded when first shown
let blindLoading = false, blindData = null;
async function loadBlind() {
  if (blindLoading || !IDX.blind) return;
  blindLoading = true;
  let q;
  try { q = new Float32Array(await fetchBuf(DATA + IDX.blind.file)); } catch (e) { console.error(e); blindLoading = false; return; }
  blindData = q;
  drawBlind();
}
function drawBlind() {
  groups.blind.children.slice().forEach((o) => { groups.blind.remove(o); o.geometry.dispose(); o.material.dispose(); });
  const q = blindData, keep = [];
  for (let k = 0; k < IDX.blind.n; k++) if (showData[4 * q[4 * k + 3]]) keep.push(k);
  const n = keep.length, h = IDX.blind.cell / 2, pos = new Float32Array(n * 12), idx = new Uint32Array(n * 6);
  for (let k = 0; k < n; k++) {
    const j = 4 * keep[k], x = q[j], y = q[j + 1], z = q[j + 2] + 0.04, o = 4 * k;
    pos.set([x - h, y - h, z, x + h, y - h, z, x - h, y + h, z, x + h, y + h, z], 12 * k);
    idx.set([o, o + 1, o + 2, o + 2, o + 1, o + 3], 6 * k);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  groups.blind.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: BLIND, transparent: true, opacity: 0.75, depthWrite: false,
    side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 })));
}
const pct = (v) => (v === null || v === undefined ? '–' : `${v < 10 ? v.toFixed(1) : Math.round(v)} %`);

// ---------------------------------------------------------------- the road-mark register: loaded when first shown
let MARKS = null, marksLine = null, marksLoading = false;
const pairs = (xy) => { const v = []; for (let i = 0; i + 1 < xy.length; i += 2) v.push([xy[i], xy[i + 1]]); return v; };
const lineGroup = (k) => (k === '004' ? 'stop' : k === '001' || k === '002' ? 'centre' : 'line');
function fatLines(segs, width, order) {
  // segs: [[x0, y0, x1, y1, colour]] on the terrain, a little above it
  const pos = [], col = [], c = new THREE.Color();
  for (const [ax, ay, bx, by, h] of segs) {
    c.setStyle(h);
    pos.push(ax, ay, terrainZ(ax, ay) + 0.08, bx, by, terrainZ(bx, by) + 0.08);
    col.push(c.r, c.g, c.b, c.r, c.g, c.b);
  }
  const g = new LineSegmentsGeometry();
  g.setPositions(pos);
  g.setColors(col);
  const m = new LineMaterial({ linewidth: width, vertexColors: true, worldUnits: false, depthTest: false, transparent: true });
  m.resolution.set(innerWidth, innerHeight);
  const l = new LineSegments2(g, m);
  l.renderOrder = order;
  return l;
}
function dots(list, colour, round, size) {
  const pos = [];
  for (const t of list) pos.push(t.xy[0], t.xy[1], terrainZ(t.xy[0], t.xy[1]) + 0.08);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const m = new THREE.ShaderMaterial({
    uniforms: { uCol: { value: new THREE.Color(colour) }, uSize: { value: size * Math.min(devicePixelRatio, 2) } },
    vertexShader: 'uniform float uSize; void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); gl_PointSize = uSize; }',
    fragmentShader: `uniform vec3 uCol; void main() { vec2 q = gl_PointCoord * 2.0 - 1.0; float r = ${round ? 'dot(q, q)' : 'max(q.x * q.x, q.y * q.y)'};
      if (r > 1.0) discard; gl_FragColor = vec4(r > 0.55 ? vec3(0.07) : uCol, 1.0); }`,
    depthTest: false, transparent: true });
  const p = new THREE.Points(g, m);
  p.renderOrder = 8;
  return p;
}
async function loadMarks() {
  if (MARKS || marksLoading) return;
  marksLoading = true;
  try {
    MARKS = await (await fetch(DATA + 'roadmarks.json')).json();
  } catch (e) { console.error(e); marksLoading = false; return; }
  const fill = [], idx = [], segs = [];
  for (const c of MARKS.cross) {
    const pts = pairs(c.xy).map(([x, y]) => new THREE.Vector2(x, y));
    if (pts.length > 2 && pts[0].distanceTo(pts[pts.length - 1]) < 1e-6) pts.pop();
    if (pts.length < 3) continue;
    const o = fill.length / 3;
    pts.forEach((v) => fill.push(v.x, v.y, terrainZ(v.x, v.y) + 0.07));
    for (const f of THREE.ShapeUtils.triangulateShape(pts, [])) idx.push(o + f[0], o + f[1], o + f[2]);
    pts.forEach((v, i) => { const w = pts[(i + 1) % pts.length]; segs.push([v.x, v.y, w.x, w.y, MK.cross]); });
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(fill, 3));
  g.setIndex(idx);
  const fm = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: MK.cross, transparent: true, opacity: 0.22,
    depthTest: false, depthWrite: false, side: THREE.DoubleSide }));
  fm.renderOrder = 5;
  groups.marks.add(fm);
  for (const l of MARKS.lines) {
    const p = pairs(l.xy), col = MK[lineGroup(l.k)];
    for (let i = 0; i + 1 < p.length; i++) segs.push([p[i][0], p[i][1], p[i + 1][0], p[i + 1][1], col]);
  }
  marksLine = fatLines(segs, 2, 6);
  groups.marks.add(marksLine);
  groups.marks.add(dots(MARKS.text, MK.text, true, 9));
  groups.marks.add(dots(MARKS.posts, MK.post, false, 9));
  marksLoading = false;
}

/** the register's record nearest a ground point: a crosswalk around it, else the nearest line, text or post within tol */
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy || 1;
  const u = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / L2));
  return Math.hypot(ax + u * dx - px, ay + u * dy - py);
}
function inside(px, py, p) {
  let r = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    if ((p[i][1] > py) !== (p[j][1] > py) && px < (p[j][0] - p[i][0]) * (py - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) r = !r;
  }
  return r;
}
function marksCard(p) {
  if (!state.marks || !MARKS) return ['', null];
  const tol = Math.min(4, Math.max(0.4, 0.012 * camera.position.distanceTo(p)));
  let best = null, bd = tol;
  for (const c of MARKS.cross) {
    const q = pairs(c.xy);
    if (inside(p.x, p.y, q)) { best = { kind: 'cross', r: c, q }; bd = 0; break; }
  }
  if (!best) {
    for (const l of MARKS.lines) {
      const q = pairs(l.xy);
      for (let i = 0; i + 1 < q.length; i++) {
        const e = segDist(p.x, p.y, q[i][0], q[i][1], q[i + 1][0], q[i + 1][1]);
        if (e < bd) { bd = e; best = { kind: 'line', r: l, q }; }
      }
    }
    for (const [kind, list, extra] of [['text', MARKS.text, 1.0], ['post', MARKS.posts, 0.6]]) {
      for (const t of list) {
        const e = Math.hypot(t.xy[0] - p.x, t.xy[1] - p.y) - extra;
        if (e < bd) { bd = e; best = { kind, r: t, q: [t.xy] }; }
      }
    }
  }
  if (!best) return ['', null];
  const { kind, r, q } = best, M = MARKS;
  const len = q.slice(1).reduce((s, v, i) => s + Math.hypot(v[0] - q[i][0], v[1] - q[i][1]), 0);
  const row = (a, b) => (b ? `<tr><td>${a}</td><td>${b}</td></tr>` : '');
  let rows = '';
  if (kind === 'cross') rows = row('Mark', 'Crosswalk') + row('Type', M.cross_kinds[r.k] || r.k);
  else if (kind === 'line') {
    rows = row('Mark', M.lane_kinds[r.k] ? M.lane_kinds[r.k][0].toUpperCase() + M.lane_kinds[r.k].slice(1) : `line, kind ${r.k}`)
      + row('Painted as', (M.lane_styles[r.k] || [])[+r.k2 - 1] || '') + row('Length', `${len.toFixed(1)} m`);
  } else if (kind === 'text') rows = row('Mark', 'Text on the road') + row('Text', r.t) + row('Direction (as recorded)', r.dir === null ? '' : `${r.dir}`);
  else rows = row('Mark', 'Post or arm for signals and signs') + row('Type', M.post_kinds[r.k] || r.k);
  rows += row('Condition', M.status[r.s] || '') + row('Installed', r.d) + row('Replaced', r.r) + row('Register number', r.id);
  const html = `<h4>Seoul's road-mark register</h4><table>${rows}</table>
    <div class="note" style="margin:2px 0 0">As the city records it (files of ${M.files.crosswalks}; text marks ${M.files.text}).
    Where it differs from the paint in the point cloud, either may be off.</div>`;
  // the record itself, outlined in white
  const segs = [];
  if (kind === 'cross' || kind === 'line') {
    const n = kind === 'cross' ? q.length : q.length - 1;
    for (let i = 0; i < n; i++) { const a = q[i], b = q[(i + 1) % q.length]; segs.push([a[0], a[1], b[0], b[1], '#ffffff']); }
  }
  return [html, segs.length ? fatLines(segs, 4, 9) : null];
}
/** where the click's ray meets the ground surface of the map (for clicks off the point cloud) */
function groundHit() {
  const o = ray.ray.origin, d = ray.ray.direction;
  if (Math.abs(d.z) < 1e-6) return null;
  let z = controls.target.z, p = null;
  for (let k = 0; k < 4; k++) {
    const t = (z - o.z) / d.z;
    if (t <= 0) return null;
    p = o.clone().addScaledVector(d, t);
    z = terrainZ(p.x, p.y);
  }
  return p;
}

// ---------------------------------------------------------------- tiles: coarse at once, full resolution near the view
async function loadFine(t) {
  t.loading = true; window.__viewer.loading++;
  try {
    const d = decode(await fetchBuf(DATA + t.file), t.n);
    if (!t.want) return;
    t.fine = points(d, t, false);
    scene.add(t.fine);
    if (t.coarse) t.coarse.visible = false;
    window.__viewer.fine++;
  } catch (e) { console.error(e); } finally { t.loading = false; window.__viewer.loading--; }
}
function unloadFine(t) {
  scene.remove(t.fine); t.fine.geometry.dispose(); t.fine = null; window.__viewer.fine--;
  if (t.coarse) t.coarse.visible = true;
}
function updateLOD() {
  if (!tiles.length) return;
  const tg = PL.on && PL.look ? PL.look.clone().sub(camera.position).setZ(0).normalize().multiplyScalar(18).add(camera.position) : controls.target;          // walking: the tiles ahead
  const d = camera.position.distanceTo(tg), R = Math.max(60, 1.3 * d);
  const order = tiles.map((t) => ({ t, dist: Math.hypot(t.cx - tg.x, t.cy - tg.y) })).sort((a, b) => a.dist - b.dist);
  let sum = 0;
  for (const { t, dist } of order) {
    t.want = dist < R + 0.7 * IDX.tile_size && sum + t.n <= BUDGET;
    if (t.want) sum += t.n;
  }
  for (const t of tiles) if (t.fine && !t.want) unloadFine(t);
  for (const { t } of order) if (t.want && !t.fine && !t.loading && window.__viewer.loading < 3) loadFine(t);
  const held = tiles.reduce((s, t) => s + (t.fine ? t.n : 0), 0);
  $('status').textContent = window.__viewer.loading ? `Loading points (${(held / 1e6).toFixed(1)} M shown)` : `${(held / 1e6).toFixed(1)} M points at full resolution`;
}

// ---------------------------------------------------------------- picking and the info card
const ray = new THREE.Raycaster();
ray.params.Points.threshold = 0.05;
const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? '–' : v.toFixed(d));
const word = (v, kind) => ({
  pass: kind === 'width' ? 'wide enough' : 'within the limit', 'too close': 'too close to call',
  fail: kind === 'width' ? 'too narrow' : kind === 'step' ? 'crosses the line' : 'over the limit', 'no data': 'no data',
}[kind === 'step' && v === 'pass' ? 'none' : v] || v);
const tag = (v, kind) => (kind === 'step' && v === 'pass' ? 'none' : `<span class="tag" style="background:${VCOL[v] || '#ddd'}">${word(v, kind)}</span>`);
// a width known as a range: [at least, at most]; 3 m is the widest told apart
const widthText = (lo, hi) => (lo === null || lo === undefined ? '–' : lo > 2.99 ? '3 m or more' : hi === null || hi === undefined || hi - lo < 0.05 ? `${fmt(lo, 1)} m`
  : hi > 2.99 ? (lo < 0.3 ? 'not known' : `${fmt(lo, 1)} m or more`) : lo < 0.3 ? `${fmt(hi, 1)} m at most` : `${fmt(lo, 1)}–${fmt(hi, 1)} m`);

function pick(ev) {
  const r = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2((ev.clientX - r.left) / r.width * 2 - 1, -(ev.clientY - r.top) / r.height * 2 + 1);
  ray.setFromCamera(ndc, camera);
  const objs = tiles.map((t) => (t.fine || t.coarse)).filter((o) => o && o.visible);
  for (const h of ray.intersectObjects(objs, false)) {
    const { d } = h.object.userData;
    if (!state.above && d.cls[h.index] === ABOVE) continue;
    if (!showData[4 * d.st[h.index]]) continue;
    return info(h.point, d, h.index);
  }
  const p = state.marks && MARKS ? groundHit() : null;          // off the cloud: the register's record, if one is there
  const [mh, mo] = p ? marksCard(p) : ['', null];
  if (mh) return showCard(`<button class="close" aria-label="Close">×</button>${mh}`, p, mo);
  $('info').hidden = true;
  groups.mark.clear();
}
function showCard(h, p, extra) {
  $('info').innerHTML = h;
  $('info').hidden = false;
  $('info').querySelector('.close').onclick = () => { $('info').hidden = true; groups.mark.clear(); };
  groups.mark.clear();
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.26, 32), new THREE.MeshBasicMaterial({ color: '#ffffff', depthTest: false }));
  ring.position.set(p.x, p.y, p.z + 0.05);
  ring.renderOrder = 10;
  groups.mark.add(ring);
  if (extra) groups.mark.add(extra);
}

// where the metres of a stretch come from: a LiDAR scan, objects of known size, or the same person's other stretches
function sizeRow(id) {
  const z = (IDX.stretches.find((x) => x.id === id) || {}).size;
  if (!z) return '';
  const by = z.by === 'lidar' ? 'a LiDAR scan of the same street'
    : z.by === 'objects' ? `${z.n} objects of known size (crossing bars, manhole covers, tactile blocks)`
      : 'the average of the same recording person';
  return `<tr><td>Sizes checked against</td><td>${by}, ±${fmt(z.err_pct, 0)} %</td></tr>`;
}

function widthHere(p, d, i) {
  let w = d.wz[i], ln = null, bd = 6, rows = '';
  if (w) {
    const free = w % 100 / 10;
    rows += `<tr><td>Widest circle that fits here</td><td><span class="v">${w >= 100 ? `${fmt(free, 1)} m or more` : free > 2.99 ? '3 m or more' : `${fmt(free, 1)} m`}</span></td></tr>`;
  }
  const own = (IDX.stretches[d.st[i]] || {}).id;       // the walk the clicked point was recorded on
  for (const l of IDX.lines) if (l.s === own) for (let k = 0; k < l.xyz.length; k++) { const e = Math.hypot(l.xyz[k][0] - p.x, l.xyz[k][1] - p.y); if (e < bd) { bd = e; ln = l.w[k]; if (ln === null) ln = 'crossing'; } }
  if (ln) rows += `<tr><td>Widest way through at this point of the walk</td><td>${ln === 'crossing' ? 'street crossing' : `<span class="v">${widthText(ln[0], ln[1])}</span>`}</td></tr>`;
  return rows ? `<h4>Clear width</h4><table>${rows}</table>` : '';
}

function info(p, d, i) {
  const c = d.cls[i], xs = d.cross[i], rg = d.run[i], lab = d.lab[i];
  let h = `<button class="close" aria-label="Close">×</button><h3>${NAMES[c]}</h3>`;
  if (LABS[lab]) h += `<div>Labelled in the photos: ${LABS[lab][0]}</div>`;
  const own = (IDX.stretches[d.st[i]] || {}).id;
  if (own) h += `<div>Recorded on ${own}</div>`;
  if (d.th[i] < S3.length) h += `<div>SAM 3 label: ${S3[d.th[i]]}</div>`;
  if (xs > -128) {
    h += `<table><tr><td>Cross slope here</td><td><span class="v">${fmt(Math.abs(xs) / 10)} %</span> (limit ${IDX.limits.cross_pct} %)</td></tr>
      <tr><td>Running grade here</td><td><span class="v">${fmt(Math.abs(rg) / 10)} %</span> (limit ${fmt(IDX.limits.running_pct)} %)</td></tr></table>
      <div class="note" style="margin:2px 0 0">10 cm cell, from a plane over 1.1 m around it.</div>`;
  }
  // the clear width here and along the walk, and the nearest 5 m section
  h += widthHere(p, d, i);
  let best = null, bd = 6;
  for (const s of IDX.sections) if (s.s === own) for (const q of s.path) { const e = Math.hypot(q[0] - p.x, q[1] - p.y); if (e < bd) { bd = e; best = s; } }
  if (best) {
    const s = best, E = IDX.errors;
    h += `<h4>5 m section, ${s.s}, ${s.from_m}–${s.to_m} m</h4><table>
      <tr><td>Overall</td><td>${tag(s.verdict)}</td></tr>
      <tr><td>Clear width, narrowest</td><td>${s.crossing && s.width_min_m === null ? 'street crossing, no sidewalk'
    : `<span class="v">${widthText(s.width_min_m, s.width_hi_m)}</span> ${tag(s.width, 'width')}`}</td></tr>
      <tr><td>Cross slope (median)</td><td><span class="v">${fmt(s.cross_pct, 1)} %</span> ${tag(s.cross)}</td></tr>
      <tr><td>Running grade (median)</td><td><span class="v">${fmt(s.running_pct, 1)} %</span> ${tag(s.running)}</td></tr>
      <tr><td>Kerb across the walking line</td><td>${tag(s.step, 'step')}</td></tr>
      ${s.blind_pct === null || s.blind_pct === undefined ? '' : `<tr><td>Sidewalk not seen (blind spots)</td><td><span class="v">${pct(s.blind_pct)}</span></td></tr>`}
      ${s.fix ? `<tr><td>What would fix it</td><td>${s.fix}</td></tr>` : ''}
      ${sizeRow(s.s)}</table>
      <div class="note" style="margin:2px 0 0">Measured to ±${E.width_m} m (width), ±${E.cross_pct} pp (cross slope),
      ±${E.running_pct_gravity_check} pp (running grade); verdicts use ±${E.running_pct} pp for both slopes.</div>`;
  }
  const [mh, mo] = marksCard(p);
  showCard(h + mh, p, mo);
}

// ---------------------------------------------------------------- panel
function legends() {
  const m = state.mode, L = IDX.limits, E = IDX.errors;
  const ticks = m === 1 ? ['0', '1', '2', '4', '6', ''] : ['0', '2', '4', '5.6', '8', ''];
  const sw = (c, t) => `<span><i class="sw" style="background:${c}"></i>${t}</span>`;
  if (THEMES[m]) {
    const missing = IDX.stretches.filter((x) => !x.sam3).length;
    $('legend').innerHTML = `<div class="leg">${THEMES[m].keys.map(([t, col]) => sw(col, t)).join('')}</div>
      ${THEMES[m].note} Labels from the photos by SAM 3 (text prompts), carried to the points where at least two frames and
      half of the frames that see a point agree; grey: no such label. Their accuracy has not been checked.
      ${missing ? `<br>Not labelled yet: ${missing} of ${IDX.stretches.length} parts.` : ''}`;
    $('labLegend').innerHTML = state.lab ? `<div class="leg">${sw('#2B7BD8', 'manhole, grate')}${sw('#7B4FD6', 'bollard')}${sw('#3BA55C', 'stairs')}${sw('#E0309A', 'crack')}</div>` : '';
  } else
  if (m === WIDTH) {
    const [a, b, c, e] = IDX.zone.edges;
    $('legend').innerHTML = `<div class="leg">${sw(WPAL[0], `under ${a} m`)}${sw(WPAL[1], `${a}–${b} m`)}${sw(WPAL[2], `${b}–${c} m`)}${sw(WPAL[3], `${c}–${e} m`)}${sw(WPAL[4], `${e} m or more`)}${sw(WUNK, 'not known')}</div>
      Clear ground around the walk, up to 6 m from it. Colour: the widest circle that fits there, free of obstacles, kerbs and
      the road. Limit ${L.width_m} m (oranges below it); measured to ±${E.width_m} m. Not known: part of the ground there was not
      recorded. No colour: not clear, or a street crossing.`;
  } else
  $('legend').innerHTML = m === 0 ? '' : `
    <div class="bar">${PAL.map((c) => `<i style="background:${c}"></i>`).join('')}</div>
    <div class="ticks">${ticks.slice(0, 5).map((t) => `<span style="text-align:left">${t}</span>`).join('')}</div>
    <div>${m === 1 ? `Cross slope, %. Limit ${L.cross_pct} % (oranges beyond it); measured to ±${E.cross_pct} pp.`
    : `Running grade, %. Limit ${fmt(L.running_pct)} % (1:18; oranges beyond it); measured to ±${E.running_pct_gravity_check} pp.`}
    Grey: ground the slope step did not check.</div>`;
  $('labLegend').innerHTML = state.lab ? `<div class="leg">${sw('#2B7BD8', 'manhole, grate')}${sw('#7B4FD6', 'bollard')}${sw('#3BA55C', 'stairs')}${sw('#E0309A', 'crack')}</div>` : '';
  if (state.blind) {
    const S = IDX.stretches.filter((x) => x.box && x.blind_pct !== null && x.blind_pct !== undefined);
    const top = [...S].sort((a, b) => b.blind_pct - a.blind_pct).slice(0, 5);
    $('blindLegend').innerHTML = `Sidewalk no photo recorded: behind poles, parked bikes and people, between the edges of the
      sidewalk. Nothing is filled in. Score: not seen, as a share of the sidewalk beside the walk.<br>Most blind parts:
      ${top.map((x) => `<button class="lnk" data-id="${x.id}">${x.id}: ${pct(x.blind_pct)}</button>`).join(' ')}`;
    $('blindLegend').querySelectorAll('button').forEach((b) => { b.onclick = () => goTo(S.find((x) => x.id === b.dataset.id)); });
  } else $('blindLegend').innerHTML = '';
  const hs = IDX.basemap.building_heights || [];
  $('bldLegend').innerHTML = state.bld && hs.length ? `Heights from OpenStreetMap for ${hs.filter((x) => x).length} of ${hs.length} buildings; the others are drawn 6 m high.` : '';
  $('marksLegend').innerHTML = state.marks ? `<div class="leg">${sw(MK.cross, 'crosswalk')}${sw(MK.stop, 'stop line')}${sw(MK.centre, 'centre line')}${sw(MK.line, 'other lines')}${sw(MK.text, 'text on the road')}${sw(MK.post, 'signal or sign post')}</div>
    The city's register of painted road marks (Seoul Open Data Plaza), where the city places them. Click a mark for its record.` : '';
  $('secLegend').innerHTML = state.sec ?`<div class="leg">${sw(VCOL.pass, 'passes')}${sw(VCOL['too close'], 'too close to call')}${sw(VCOL.fail, 'fails')}${sw(VCOL['no data'], 'no data')}</div>Width, both slopes and kerbs across the walking line, every 5 m.` : '';
}
function apply() {
  setU('uMode', state.mode);
  if (state.mode === WIDTH) loadZone();
  setU('uTheme', themeLUT(state.mode));
  setU('uObst', +state.obst); setU('uKerb', +state.kerb); setU('uTact', +state.tact); setU('uLab', +state.lab); setU('uAbove', +state.above);
  groups.sec.visible = state.sec; groups.osm.visible = state.osm; groups.bld.visible = state.bld;
  groups.marks.visible = state.marks;
  groups.blind.visible = state.blind;
  if (state.marks) loadMarks();
  if (state.blind) loadBlind();
  legends();
}
document.querySelectorAll('input[name=mode]').forEach((r) => r.addEventListener('change', () => { state.mode = +r.value; apply(); }));
for (const k of SHOW) $(k).addEventListener('change', (e) => { state[k] = e.target.checked; apply(); });
$('panelToggle').onclick = () => document.body.classList.toggle('panel-open');

function view(top) {
  pausePlay(); lens(false);
  const [cx, cy, cz] = IDX.centre, ext = IDX.extent;
  const span = Math.max(ext[2] - ext[0], ext[3] - ext[1]) * Math.max(1, 1.3 / camera.aspect);   // portrait screens: further out
  controls.target.set(cx, cy, cz);
  if (top) camera.position.set(cx, cy - 0.01 * span, cz + 1.1 * span);
  else camera.position.set(cx + 0.35 * span, cy - 0.55 * span, cz + 0.55 * span);
  controls.update();
}
function goTo(x) {
  pausePlay(); lens(false);
  const b = x.box, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2, span = Math.max(40, Math.hypot(b[2] - b[0], b[3] - b[1]));
  const z = x.z;
  controls.target.set(cx, cy, z);
  camera.position.set(cx + 0.3 * span, cy - 0.5 * span, z + 0.5 * span);
  controls.update();
}
$('reset').onclick = () => { $('goto').value = ''; view(false); };
$('top').onclick = () => { pausePlay(); lens(false); const t = controls.target; const d = camera.position.distanceTo(t); camera.position.set(t.x, t.y - 0.01 * d, t.z + d); controls.update(); };
$('link').onclick = () => {
  const r = (v) => v.toArray().map((x) => x.toFixed(2)).join(',');
  const q = new URLSearchParams({ cam: r(camera.position), tgt: r(controls.target), mode: state.mode,
    show: SHOW.filter((k) => state[k]).join(',') });
  if (hiddenWalks.size) q.set('hide', [...hiddenWalks].map((w) => w.replace(' walk ', '')).join(','));
  history.replaceState(null, '', `?${q}`);
  navigator.clipboard?.writeText(location.href).catch(() => {});
  $('link').textContent = 'Link copied';
  setTimeout(() => { $('link').textContent = 'Link to this view'; }, 1500);
};

let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; });
renderer.domElement.addEventListener('pointerup', (e) => {
  if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) < 5 && e.button === 0) pick(e);
  down = null;
});
function resize() {
  camera.aspect = innerWidth / innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
  setU('uProj', renderer.domElement.height / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)));
  if (secLine) secLine.resolution.set(innerWidth, innerHeight);
  if (marksLine) marksLine.material.resolution.set(innerWidth, innerHeight);
}
addEventListener('resize', resize);

// ---------------------------------------------------------------- walk along: the camera follows a walker's path, at the walker's own pace
const EYE = 1.6, AHEAD = 5;                          // m: eye height, how far ahead the walker looks
const PL = { on: false, all: true, routes: [], i: 0, t: 0, speed: 1, yaw: 0, pitch: 0, held: 0, drag: null, flight: null, wait: 0, look: null };
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** one route per walk: its parts in order, two positions a second as filmed (a gap takes as long as walking briskly over it), smoothed over 4 s */
function makeRoutes() {
  const W = new Map();
  for (const l of IDX.lines) { if (l.xyz.length > 3) { const w = walkOf(l.s); if (!W.has(w)) W.set(w, []); W.get(w).push(...l.xyz); } }
  return [...W].map(([id, X]) => {
    const n = X.length, T = new Float64Array(n), S = new Float64Array(n), Q = X.map((_, i) => {
      let s = 0; const q = [0, 0, 0];
      for (let k = -4; k <= 4; k++) { const p = X[Math.min(n - 1, Math.max(0, i + k))], w = 5 - Math.abs(k); s += w; for (let c = 0; c < 3; c++) q[c] += w * p[c]; }
      return q.map((v) => v / s);
    });
    for (let i = 1; i < n; i++) {
      T[i] = T[i - 1] + Math.max(0.5, Math.hypot(X[i][0] - X[i - 1][0], X[i][1] - X[i - 1][1]) / 2.5);
      S[i] = S[i - 1] + Math.hypot(Q[i][0] - Q[i - 1][0], Q[i][1] - Q[i - 1][1]);
    }
    return { id, Q, T, S, end: T[n - 1], m: S[n - 1] };
  });
}
function between(A, v) { let a = 0, b = A.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (A[m] <= v) a = m; else b = m; } return [a, Math.min(1, Math.max(0, (v - A[a]) / Math.max(1e-6, A[b] - A[a])))]; }
const onPath = (r, [a, f]) => new THREE.Vector3(...[0, 1, 2].map((c) => r.Q[a][c] + f * (r.Q[Math.min(a + 1, r.Q.length - 1)][c] - r.Q[a][c])));
/** where the walker's eyes are at time t, and the point ahead on the path they look at */
function pose(r, t, ahead = AHEAD) {
  const k = between(r.T, t), p = onPath(r, k), s = r.S[k[0]] + k[1] * (r.S[Math.min(k[0] + 1, r.S.length - 1)] - r.S[k[0]]);
  let q = onPath(r, between(r.S, Math.min(r.m, s + ahead)));
  const rest = s + ahead - r.m;
  if (rest > 0) {                                    // the end of the walk: on in its last direction
    const a = onPath(r, between(r.S, Math.max(0, r.m - 4))), b = onPath(r, between(r.S, r.m)), d = b.clone().sub(a).setZ(0);
    if (d.length() > 0.1) q = b.addScaledVector(d.normalize(), rest);
  }
  p.z += EYE; q.z += EYE - 0.6;
  return [p, q];
}
const lens = (walking) => { camera.fov = walking ? (camera.aspect < 1 ? 78 : 62) : 50; camera.near = walking ? 0.5 : 0.05; resize(); };
function playerText() {
  const r = PL.routes[PL.i]; if (!r) return;
  $('along').value = 1000 * PL.t / r.end;
  $('playText').textContent = `${PL.all ? `${r.id}, ` : ''}${clock(PL.t)} of ${clock(r.end)}`;
  $('speedText').textContent = `${+PL.speed.toFixed(2)}×`;
}
function pausePlay() {
  if (!PL.on) return;
  PL.on = false; PL.flight = null; controls.enabled = true;
  $('play').textContent = 'Play'; $('play').setAttribute('aria-pressed', false);
  const d = new THREE.Vector3(); camera.getWorldDirection(d);
  controls.target.copy(camera.position).addScaledVector(d, AHEAD); controls.update();
}
function toStart(seconds = 2.2) {                    // glide to where the walk stands at PL.t, then wait there for the points
  const [p, q] = pose(PL.routes[PL.i], PL.t), d = new THREE.Vector3(); camera.getWorldDirection(d);
  PL.flight = { f: 0, seconds: camera.position.distanceTo(p) < 3 ? 0.4 : seconds, p0: camera.position.clone(), q0: camera.position.clone().addScaledVector(d, Math.min(200, Math.max(AHEAD, camera.position.distanceTo(controls.target)))), p1: p, q1: q, v0: camera.fov };
  PL.yaw = PL.pitch = 0; PL.look = q.clone(); PL.wait = 6;
}
function startPlay() {
  const r = PL.routes[PL.i]; if (!r) return;
  if (PL.t >= r.end - 0.5) PL.t = 0;
  if (hiddenWalks.has(r.id)) { hiddenWalks.delete(r.id); applyWalks(); }
  PL.on = true; controls.enabled = false; $('info').hidden = true; groups.mark.clear(); document.body.classList.remove('panel-open');
  $('play').textContent = 'Pause'; $('play').setAttribute('aria-pressed', true);
  toStart(); playerText();
}
function chooseWalk(id, t = 0) {                     // '' = all walks, one after the other
  PL.all = !id; PL.i = Math.max(0, PL.routes.findIndex((r) => r.id === id)); PL.t = t; $('playWalk').value = id; playerText();
}
function stepPlay(dt) {
  const r = PL.routes[PL.i];
  if (PL.flight) {
    const F = PL.flight; F.f = Math.min(1, F.f + dt / F.seconds); const e = F.f * F.f * (3 - 2 * F.f), v = camera.aspect < 1 ? 78 : 62;
    camera.position.lerpVectors(F.p0, F.p1, e); PL.look.lerpVectors(F.q0, F.q1, e); camera.fov = F.v0 + (v - F.v0) * e; camera.updateProjectionMatrix(); camera.lookAt(PL.look);
    if (F.f === 1) { PL.flight = null; lens(true); }
    return;
  }
  if (PL.wait > 0) { PL.wait = window.__viewer.loading ? PL.wait - dt : 0; if (PL.wait > 0) return; }
  PL.t += dt * PL.speed;
  if (PL.t >= r.end) {
    if (!PL.all || PL.i === PL.routes.length - 1) { PL.t = r.end; playerText(); return pausePlay(); }
    do PL.i++; while (PL.i < PL.routes.length - 1 && hiddenWalks.has(PL.routes[PL.i].id));
    PL.t = 0; playerText(); return toStart(3);
  }
  const [p, q] = pose(r, PL.t), s = 1 - Math.exp(-dt * 3 * Math.max(1, PL.speed));
  camera.position.lerp(p, 1 - Math.exp(-dt * 8 * Math.max(1, PL.speed))); PL.look.lerp(q, s);
  if (!PL.drag && (PL.held += dt) > 2.5) { const b = Math.exp(-dt * 2); PL.yaw *= b; PL.pitch *= b; }          // the eyes come back to the path
  const d = PL.look.clone().sub(camera.position), az = Math.atan2(d.y, d.x) + PL.yaw, el = Math.min(1.2, Math.max(-1.2, Math.atan2(d.z, Math.hypot(d.x, d.y)) + PL.pitch));
  camera.lookAt(camera.position.x + Math.cos(az) * Math.cos(el), camera.position.y + Math.sin(az) * Math.cos(el), camera.position.z + Math.sin(el));
  playerText();
}
function player() {
  PL.routes = makeRoutes();
  const areas = [...new Set(PL.routes.map((r) => r.id[0]))];
  $('playWalk').innerHTML = '<option value="">All walks</option>' + areas.map((a) => `<optgroup label="Area ${a}">${PL.routes.filter((r) => r.id[0] === a).map((r) => `<option value="${r.id}">${r.id} (${Math.round(r.m)} m, ${clock(r.end)})</option>`).join('')}</optgroup>`).join('');
  $('playWalk').onchange = (e) => { chooseWalk(e.target.value); if (PL.on) toStart(); };
  $('play').onclick = () => (PL.on ? pausePlay() : startPlay());
  $('along').oninput = (e) => {
    PL.t = e.target.value / 1000 * PL.routes[PL.i].end; const [p, q] = pose(PL.routes[PL.i], PL.t);
    PL.flight = null; PL.look = q.clone(); lens(true); camera.position.copy(p); camera.lookAt(q); if (!PL.on) { controls.target.copy(q); controls.update(); } playerText();
  };
  $('speed').oninput = (e) => { PL.speed = +e.target.value; playerText(); };
  addEventListener('keydown', (e) => { if (e.code === 'Space' && !/INPUT|SELECT|BUTTON|SUMMARY/.test(document.activeElement.tagName)) { e.preventDefault(); $('play').click(); } });
  const el = renderer.domElement;                    // looking around while walking
  el.addEventListener('pointerdown', (e) => { if (PL.on) PL.drag = [e.clientX, e.clientY, PL.yaw, PL.pitch]; });
  addEventListener('pointermove', (e) => { if (PL.drag) { const k = THREE.MathUtils.degToRad(camera.fov) / innerHeight; PL.yaw = PL.drag[2] + (e.clientX - PL.drag[0]) * k; PL.pitch = PL.drag[3] + (e.clientY - PL.drag[1]) * k; } });
  addEventListener('pointerup', () => { PL.drag = null; PL.held = 0; }); addEventListener('pointercancel', () => { PL.drag = null; });
  chooseWalk('');
}

// ---------------------------------------------------------------- start
async function main() {
  IDX = await (await fetch(DATA + 'index.json')).json();
  if (IDX.point_size) matFine.uniforms.uSizes.value.set(...IDX.point_size);   // m: above the ground, ground, obstacles
  TER = new Float32Array(await fetchBuf(DATA + IDX.terrain.file));
  const len = IDX.stretches.reduce((s, x) => s + x.length_m, 0);
  const walks = new Set(IDX.stretches.map((x) => x.id.split(',')[0]));
  const areas = [...new Set(IDX.stretches.map((x) => x.area))];
  $('sub').textContent = `Area${areas.length > 1 ? 's' : ''} ${areas.length > 1 ? `${areas.slice(0, -1).join(', ')} and ${areas[areas.length - 1]}` : areas[0]}. 3D point clouds from walking videos: ${walks.size} walks in ${IDX.stretches.length} parts, ${(len / 1000).toFixed(1)} km.`;
  const withBox = IDX.stretches.filter((x) => x.box);
  $('goto').innerHTML = '<option value="">Everything</option>'
    + areas.map((ar) => `<option value="${ar}">Area ${ar}</option>`).join('')
    + areas.map((ar) => `<optgroup label="Area ${ar}">` + withBox.map((x, k) => (x.area === ar
      ? `<option value="${k}">${x.id} (${Math.round(x.length_m)} m${x.blind_pct === null || x.blind_pct === undefined ? '' : `, ${pct(x.blind_pct)} blind`})</option>` : '')).join('') + '</optgroup>').join('');
  $('goto').onchange = (e) => {
    const v = e.target.value;
    if (v === '') { chooseWalk(''); return view(false); }
    if (!areas.includes(v)) { chooseWalk(walkOf(withBox[+v].id)); return goTo(withBox[+v]); }
    const S = withBox.filter((x) => x.area === v), m = (f, k) => f(...S.map((x) => x.box[k]));
    const zs = S.map((x) => x.z).sort((p, q) => p - q);
    return goTo({ box: [m(Math.min, 0), m(Math.min, 1), m(Math.max, 2), m(Math.max, 3)], z: zs[zs.length >> 1] });
  };
  $('s3modes').hidden = !IDX.stretches.some((x) => x.sam3);       // the SAM 3 colourings once any part is labelled
  basemap();
  buildings3d();
  walkList();
  player();
  if (params.get('hide')) for (const w of params.get('hide').split(',')) hiddenWalks.add(w.replace(/^([A-Z])/, '$1 walk '));
  applyWalks();
  resize();
  const coarse = await fetchBuf(DATA + IDX.coarse_file);
  tiles = IDX.tiles.map((t) => {
    const T = { ...t, cx: t.origin[0] + IDX.tile_size / 2, cy: t.origin[1] + IDX.tile_size / 2, fine: null, loading: false, want: false };
    T.coarse = points(decode(coarse.slice(t.coarse_off, t.coarse_off + IDX.point_bytes * t.coarse_n), t.coarse_n), t, true);
    scene.add(T.coarse);
    return T;
  });
  // a view and layers from the address (Link to this view)
  if (params.get('mode') && !(THEMES[+params.get('mode')] && $('s3modes').hidden)) {
    state.mode = +params.get('mode'); document.querySelector(`input[name=mode][value="${state.mode}"]`).checked = true;
  }
  if (params.has('show')) {
    const on = new Set(params.get('show').split(','));
    for (const k of SHOW) { state[k] = on.has(k); $(k).checked = state[k]; }
  }
  if (params.get('panel') === '0') $('panel').style.display = 'none';
  apply();
  if (params.get('cam') && params.get('tgt')) {
    camera.position.set(...params.get('cam').split(',').map(Number));
    controls.target.set(...params.get('tgt').split(',').map(Number));
    controls.update();
  } else view(false);
  setInterval(updateLOD, 250);
  updateLOD();
  window.__viewer.ready = true;
  window.__viewer.play = PL;
  if (+params.get('speed')) { PL.speed = Math.min(4, Math.max(0.5, +params.get('speed'))); $('speed').value = PL.speed; }
  if (params.has('play')) { chooseWalk(params.get('play').replace(/^([A-Z])/, '$1 walk '), +params.get('t') || 0); startPlay(); }          // ?play=A4&t=60&speed=1.5
}
const compass = $('compass').firstElementChild;
let lastFrame = performance.now();
renderer.setAnimationLoop((now) => {
  const dt = Math.min(0.1, Math.max(0, (now - lastFrame) / 1000)); lastFrame = now;
  if (PL.on) stepPlay(dt); else controls.update();
  const dir = camera.getWorldDirection(new THREE.Vector3()), az = Math.atan2(-dir.x, -dir.y);
  compass.style.transform = `rotate(${(Math.PI - az) * 180 / Math.PI}deg) translateY(-1px)`;
  renderer.render(scene, camera);
});
main().catch((e) => { $('status').textContent = `Could not load the data: ${e.message}`; console.error(e); });
