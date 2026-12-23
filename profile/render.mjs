// Draws every card in light and dark into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const here = (p) => new URL(p, import.meta.url);
const config = JSON.parse(await readFile(here('./config.json'), 'utf8'));
const fonts = {
  400: await readFile(here('./fonts/JetBrainsMono-Regular.ttf')),
  700: await readFile(here('./fonts/JetBrainsMono-Bold.ttf')),
};

const FULL = 1280;
const HALF = 630;
const LOOP = 14; // seconds per build / hold / clear cycle

// Pick one with "color" in config.json.
const PALETTES = {
  red: {
    light: {
      card: '#FBF3EC', border: '#EAD3CC', text: '#1E0B0C', muted: '#7A5E5A',
      levels: ['#F1E2DD', '#F7C6BF', '#F08A80', '#E1141A', '#9A0B10'],
      accent: '#C41016', glow: '#FFFFFF',
      languages: ['#E1141A', '#7A0A0E', '#F08A80', '#B98A82', '#4A2A28', '#E3B9B0'],
    },
    dark: {
      card: '#140A0B', border: '#2E1A1C', text: '#FBF3EC', muted: '#A98F8B',
      levels: ['#201110', '#4C1719', '#84282B', '#BE4145', '#E08486'],
      accent: '#E08486', glow: '#FFFFFF',
      languages: ['#BE4145', '#EBA5A2', '#7A2327', '#F0D5D0', '#A98F8B', '#5C3A38'],
    },
  },
  pink: {
    light: {
      card: '#FDF2F6', border: '#F0CFDC', text: '#220A14', muted: '#80596A',
      levels: ['#F5E1E9', '#FBC4D8', '#F47FB0', '#E0257A', '#9C0F52'],
      accent: '#C2185F', glow: '#FFFFFF',
      languages: ['#E0257A', '#7A0C40', '#F47FB0', '#B98AA0', '#4A2838', '#E8BACD'],
    },
    dark: {
      card: '#140A10', border: '#2F1A25', text: '#FDF0F6', muted: '#AB8C9B',
      levels: ['#24101A', '#5C0D36', '#9C1259', '#EC2A86', '#FF74B5'],
      accent: '#FF74B5', glow: '#FFFFFF',
      languages: ['#EC2A86', '#FFA6D0', '#8E1050', '#FCD9E8', '#AB8C9B', '#5E3A4C'],
    },
  },
};
const THEMES = PALETTES[config.color ?? 'red'];
if (!THEMES) throw new Error(`Unknown color "${config.color}" in config.json. Use: ${Object.keys(PALETTES).join(', ')}`);

// ---------- helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const r1 = (n) => Math.round(n * 10) / 10;

// Seeded, so the same data always gives the same files.
function rng(seed) {
  let a = createHash('sha1').update(seed).digest().readUInt32LE(0);
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix = (a, b, t) => {
  const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
};
const ramp = (colors, n) =>
  Array.from({ length: n }, (_, i) => {
    const pos = (i / (n - 1)) * (colors.length - 1);
    const k = Math.min(Math.floor(pos), colors.length - 2);
    return mix(colors[k], colors[k + 1], pos - k);
  });

function wrap(text, max) {
  const lines = [''];
  for (const word of text.split(/\s+/)) {
    const line = lines.at(-1);
    if (line && line.length + 1 + word.length > max) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines;
}

const KEYFRAMES = `
@keyframes pop{0%{opacity:0;transform:scale(.2)}3%{opacity:1;transform:scale(1.12)}5%,88%{opacity:1;transform:none}92%,100%{opacity:0;transform:scale(.5)}}
@keyframes fade{0%{opacity:0}4%,88%{opacity:1}92%,100%{opacity:0}}
@keyframes drop{0%{opacity:0;transform:translateY(-60px)}4%,88%{opacity:1;transform:none}92%,100%{opacity:0;transform:none}}
@keyframes flip{0%{opacity:0;transform:scaleX(0)}4%,88%{opacity:1;transform:none}92%,100%{opacity:0;transform:scaleX(0)}}
@keyframes grow{0%{transform:scaleY(0)}12%,88%{transform:none;opacity:1}92%,100%{transform:none;opacity:0}}
@keyframes noise{0%{opacity:0}2%,10%{opacity:1}17%,100%{opacity:0}}
@keyframes sweep{0%,36%{opacity:0}39%{opacity:.6}43%,100%{opacity:0}}`;

// One SVG card. Text goes through text() so the font can be cut to the letters used.
class Card {
  constructor(width, height, theme, label) {
    Object.assign(this, { width, height, theme, label, body: [], delays: new Set(), glyphs: { 400: new Set(), 700: new Set() } });
  }
  add(s) { this.body.push(s); }
  // class list for an animation that starts after `sec` seconds
  anim(name, sec = 0) {
    const n = Math.round(sec * 20);
    this.delays.add(n);
    return `a ${name} d${n}`;
  }
  rect(x, y, size, fill, cls = '', rx = size * 0.22) {
    this.add(`<rect${cls && ` class="${cls}"`} x="${r1(x)}" y="${r1(y)}" width="${r1(size)}" height="${r1(size)}" rx="${r1(rx)}" fill="${fill}"/>`);
  }
  text(x, y, str, { size = 20, fill = this.theme.text, weight = 400, anchor = 'start', cls = '', max } = {}) {
    str = String(str);
    const width = str.length * size * 0.6; // JetBrains Mono is 0.6em per letter
    const left = anchor === 'end' ? x - width : anchor === 'middle' ? x - width / 2 : x;
    if (left < 0 || left + width > (max ?? this.width - 10)) {
      console.warn(`  ! "${str}" is too long for the ${this.label} card; shorten it in config.json`);
      process.exitCode = 1;
    }
    for (const ch of str) this.glyphs[weight].add(ch);
    this.add(`<text${cls && ` class="${cls}"`} x="${r1(x)}" y="${r1(y)}" font-size="${size}" font-weight="${weight}" fill="${fill}"${anchor === 'start' ? '' : ` text-anchor="${anchor}"`} xml:space="preserve">${esc(str)}</text>`);
  }
  heading(str, note) {
    this.text(30, 46, '$', { size: 20, fill: this.theme.accent, weight: 700 });
    this.text(54, 46, str, { size: 20, weight: 700 });
    if (note) this.text(this.width - 30, 46, note, { size: 16, fill: this.theme.muted, anchor: 'end' });
  }
  async render() {
    const faces = [];
    for (const [weight, set] of Object.entries(this.glyphs)) {
      if (!set.size) continue;
      const font = await subsetFont(fonts[weight], [...set].sort().join(''), { targetFormat: 'woff2' });
      faces.push(`@font-face{font-family:JBM;font-weight:${weight};src:url(data:font/woff2;base64,${font.toString('base64')}) format('woff2')}`);
    }
    const body = this.body.join('\n');
    const frames = KEYFRAMES.trim().split('\n').filter((k) => body.includes(` ${k.match(/@keyframes (\w+)/)[1]} d`));
    const names = frames.map((k) => k.match(/@keyframes (\w+)/)[1]);
    const css = [
      ...faces,
      `text{font-family:JBM,'JetBrains Mono',ui-monospace,monospace;font-variant-ligatures:none}`,
      `.a{animation-duration:${LOOP}s;animation-iteration-count:infinite;animation-fill-mode:backwards;animation-timing-function:ease-out;transform-box:fill-box;transform-origin:center}`,
      `.noise,.sweep{opacity:0}.grow{transform-origin:top}`,
      ...names.map((n) => `.${n}{animation-name:${n}}`),
      [...this.delays].sort((a, b) => a - b).map((n) => `.d${n}{animation-delay:${n / 20}s}`).join(''),
      ...frames,
      `@media(prefers-reduced-motion:reduce){.a{animation:none}}`,
    ].join('\n');
    const { width: w, height: h, theme } = this;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(this.label)}">
<style>${css}</style>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="16" fill="${theme.card}" stroke="${theme.border}" stroke-width="2"/>
${body}
</svg>
`;
  }
}

// ---------- icons ----------
const bySlug = new Map(Object.values(simpleIcons).map((i) => [i.slug, i.path]));
// Simple line icons (24x24) for logos simple-icons doesn't have.
const LINE_ICONS = {
  aws: 'M7 18h10a4.5 4.5 0 0 0 .6-8.96A6 6 0 0 0 6.1 10.1 4 4 0 0 0 7 18Z',
  nmap: 'M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c5 5.5 5 12.5 0 18M12 3c-5 5.5-5 12.5 0 18',
  linkedin: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM7.5 10.5V17M7.5 7v.1M11.5 17v-6.5M11.5 13.5c0-4 5-4 5 0V17',
  fallback: 'M8 7l-5 5 5 5M16 7l5 5-5 5M14 4l-4 16',
};
function icon(slug, x, y, size, fill) {
  const at = `transform="translate(${r1(x)} ${r1(y)}) scale(${r1((size / 24) * 10) / 10})"`;
  if (bySlug.has(slug)) return `<path ${at} fill="${fill}" d="${bySlug.get(slug)}"/>`;
  if (!LINE_ICONS[slug]) console.warn(`  no logo for "${slug}", using a generic icon`);
  return `<path ${at} fill="none" stroke="${fill}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="${LINE_ICONS[slug] ?? LINE_ICONS.fallback}"/>`;
}

// ---------- pixel font: 5 columns per letter, lowest bit is the top row ----------
const PIXELS = Object.fromEntries(
  `A7E1111117E B7F49494936 C3E41414122 D7F4141221C E7F49494941 F7F09090901 G3E4149497A H7F0808087F I00417F4100 J2040413F01
K7F08142241 L7F40404040 M7F020C027F N7F0408107F O3E4141413E P7F09090906 Q3E4151215E R7F09192946 S4649494931 T01017F0101
U3F4040403F V1F2040201F W3F4038403F X6314081463 Y0708700807 Z6151494543 03E5149453E 100427F4000 24261514946 32141454B31
41814127F10 52745454539 63C4A494930 70171090503 83649494936 9064949291E`
    .split(/\s+/)
    .map((g) => [g[0], g.slice(1).match(/../g).map((h) => parseInt(h, 16))]),
);
function nameColumns(name) {
  const cols = [];
  for (const ch of name.toUpperCase()) {
    const glyph = PIXELS[ch]?.slice();
    if (!glyph) { cols.push(0, 0); continue; }
    while (glyph[0] === 0) glyph.shift();
    while (glyph.at(-1) === 0) glyph.pop();
    if (cols.length) cols.push(0);
    cols.push(...glyph);
  }
  return cols;
}

// ---------- portrait: a grid of brightness values, null = background ----------
const GRID = config.photo.grid ?? 40;
const coverage = Array(GRID * GRID).fill(1); // how much of each square the person fills
async function portrait() {
  const file = here(`./${config.photo.file}`);
  if (!existsSync(file)) {
    console.log(`  no profile/${config.photo.file} yet: drawing a padlock instead`);
    return padlock();
  }
  const image = sharp(await readFile(file)).rotate();
  const { data: full, info } = await image.toBuffer({ resolveWithObject: true });
  const { x, y, size } = config.photo.crop;
  const side = Math.round(Math.min(info.width, info.height) * size);
  const left = Math.min(Math.round(info.width * x), info.width - side);
  const top = Math.min(Math.round(info.height * y), info.height - side);
  // Find the background at higher detail, so edge squares don't pick up its colour.
  const K = Math.max(5, Math.round(320 / GRID));
  const N = GRID * K;
  const px = await sharp(full).extract({ left, top, width: side, height: side }).resize(N, N).removeAlpha().toColourspace('srgb').raw().toBuffer();
  const at = (i) => [px[i * 3], px[i * 3 + 1], px[i * 3 + 2]];
  const corners = [at(0), at(N - 1)];
  const isBackdrop = (i) => corners.some((c) => Math.hypot(...at(i).map((v, k) => v - c[k])) < 48);

  // Flood in from the top and sides, so light areas inside the face are kept.
  const empty = new Uint8Array(N * N);
  const queue = [];
  for (let k = 0; k < N; k++) queue.push(k, k * N, k * N + N - 1);
  while (queue.length) {
    const i = queue.pop();
    if (empty[i] || !isBackdrop(i)) continue;
    empty[i] = 1;
    const c = i % N;
    if (c > 0) queue.push(i - 1);
    if (c < N - 1) queue.push(i + 1);
    if (i >= N) queue.push(i - N);
    if (i < N * (N - 1)) queue.push(i + N);
  }
  // Trim the outline a little: its pixels are tinted by the old background.
  const trim = Math.round(N / 90);
  const nearEdge = (c, r) => {
    for (let y = Math.max(0, r - trim); y <= Math.min(N - 1, r + trim); y += 2) for (let x = Math.max(0, c - trim); x <= Math.min(N - 1, c + trim); x += 2) if (empty[y * N + x]) return true;
    return false;
  };
  // Average brightness of each dot, counting only pixels that are part of the person.
  const lum = Array.from({ length: GRID * GRID }, (_, i) => {
    const [c0, r0] = [(i % GRID) * K, Math.floor(i / GRID) * K];
    let [sum, n] = [0, 0];
    for (let r = r0; r < r0 + K; r++) for (let c = c0; c < c0 + K; c++) {
      if (nearEdge(c, r)) continue;
      const [red, green, blue] = at(r * N + c);
      sum += 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      n++;
    }
    coverage[i] = n / (K * K);
    return coverage[i] > 0.3 ? Math.log(8 + sum / n) : null; // log, so shadows keep their detail
  });
  // Blur that ignores the background, so no bright rim appears along the outline.
  const blur = (values, sigma) => {
    const reach = Math.ceil(sigma * 2.5);
    const weights = Array.from({ length: reach * 2 + 1 }, (_, k) => Math.exp(-((k - reach) ** 2) / (2 * sigma * sigma)));
    let [v, w] = [values.map((x) => x ?? 0), values.map((x) => (x === null ? 0 : 1))];
    for (const step of [1, GRID]) {
      const pass = (src) => src.map((_, i) => {
        const p = step === 1 ? i % GRID : Math.floor(i / GRID);
        let total = 0;
        for (let k = -reach; k <= reach; k++) if (p + k >= 0 && p + k < GRID) total += src[i + k * step] * weights[k + reach];
        return total;
      });
      [v, w] = [pass(v), pass(w)];
    }
    return v.map((x, i) => (w[i] ? x / w[i] : 0));
  };
  // Even out the light from one side, then bring up the features.
  const { even = 0.5, detail = 1.3 } = config.photo;
  const light = blur(lum, GRID / 7);
  const soft = blur(lum, GRID / 90);
  const inside = light.filter((_, i) => lum[i] !== null);
  const middle = inside.reduce((n, v) => n + v, 0) / inside.length;
  const toned = lum.map((v, i) => (v === null ? null : middle + (1 - even) * (light[i] - middle) + detail * (soft[i] - light[i]) + 1.2 * (v - soft[i])));
  const sorted = toned.filter((v) => v !== null).sort((p, q) => p - q);
  const lo = sorted[Math.floor(sorted.length * 0.02)] ?? 0;
  const hi = sorted[Math.floor(sorted.length * 0.985)] ?? 1;
  return toned.map((v) => (v === null ? null : Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1)))));
}
function padlock() {
  return Array.from({ length: GRID * GRID }, (_, i) => {
    const c = Math.floor(((i % GRID) * 40) / GRID);
    const r = Math.floor((Math.floor(i / GRID) * 40) / GRID);
    const ring = Math.hypot(c - 19.5, r - 14);
    const shackle = (r <= 14 && ring >= 7 && ring <= 11) || (r > 14 && r < 18 && Math.abs(c - 19.5) >= 7 && Math.abs(c - 19.5) <= 11);
    const corner = (c === 5 || c === 34) && (r === 18 || r === 36);
    const body = r >= 18 && r <= 36 && c >= 5 && c <= 34 && !corner;
    const keyhole = Math.hypot(c - 19.5, r - 25) < 3.2 || (r >= 27 && r <= 32 && Math.abs(c - 19.5) < 1.6);
    if (!(shackle || body) || keyhole) return null;
    const shade = shackle ? 0.95 - ring * 0.02 - (c / 40) * 0.45 : 1 - ((c - 5) / 30) * 0.45 - ((r - 18) / 18) * 0.5;
    return Math.min(1, Math.max(0, shade));
  });
}

// ---------- data ----------
function sampleData() {
  const rand = rng('sample');
  const days = Array.from({ length: 365 }, (_, i) => {
    const date = new Date(Date.UTC(2026, 0, 4 + i)).toISOString().slice(0, 10);
    const level = (i > 200 && i < 224) || rand() > 0.55 ? 1 + Math.floor(rand() * 4) : 0;
    return { date, level, count: level * 2 };
  });
  return {
    sample: true, commits: 420, pullRequests: 24, issues: 12, stars: 36, repos: 18,
    languages: { Python: 62, JavaScript: 20, HTML: 10, CSS: 5, Shell: 3 },
    totalContributions: days.reduce((n, d) => n + d.count, 0), days,
  };
}
const dataFile = here('./data/github.json');
const data = existsSync(dataFile) ? JSON.parse(await readFile(dataFile, 'utf8')) : sampleData();
const note = (real) => (data.sample ? 'Sample data' : real);

function streaks(days) {
  let run = [];
  let longest = [];
  for (const d of days) {
    run = d.count > 0 ? [...run, d] : [];
    if (run.length > longest.length) longest = run;
  }
  // Today may still be empty, which doesn't end the streak yet.
  let end = days.length;
  if (end && days[end - 1].count === 0) end--;
  let start = end;
  while (start > 0 && days[start - 1].count > 0) start--;
  return { longest, current: days.slice(start, end) };
}
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
const shortDate = (iso) => `${MONTHS[+iso.slice(5, 7) - 1]} ${+iso.slice(8, 10)}`;
const range = (run) => (run.length ? `${shortDate(run[0].date)} - ${shortDate(run.at(-1).date)}` : 'none yet');

// ---------- cards ----------
const face = await portrait();

function header(t, mode) {
  const c = new Card(FULL, 420, t, `${config.shortName}. ${config.role}. ${config.location}.`);
  const rand = rng('header');
  const pitch = 360 / GRID;
  // Portrait shades reach a bit past the usual five, for deeper shadows and highlights.
  const tones = [mix(t.levels[0], t.levels[1], 0.75), ...t.levels.slice(1), mix(t.levels[4], t.text, mode === 'dark' ? 0.4 : 0.35)];
  const shades = ramp(tones, 14);
  // Each dot is a zero-length line with round ends: a few bytes instead of a whole element.
  const dots = (cells, color, size) => `<path d="${cells.map(([col, row]) => `M${r1(30 + (col + 0.5) * pitch)} ${r1(30 + (row + 0.5) * pitch)}h.01`).join('')}" stroke="${color}" stroke-width="${r1(size)}" stroke-linecap="round" fill="none"/>`;
  const blank = [];
  const groups = new Map();
  face.forEach((v, i) => {
    const col = i % GRID;
    const row = Math.floor(i / GRID);
    if (v === null) { blank.push([col, row]); return; }
    const step = Math.round((mode === 'dark' ? v : 1 - v) * 13); // light mode: dark parts get the strong colour
    const size = Math.round((0.45 + 0.55 * coverage[i]) * 5) / 5; // dots on the outline shrink to fit it
    const delay = Math.round(((col + row) / (2 * GRID - 2)) * 24 + rand() * 12);
    if (!groups.has(delay)) groups.set(delay, new Map());
    const key = `${step} ${size}`;
    if (!groups.get(delay).has(key)) groups.get(delay).set(key, []);
    groups.get(delay).get(key).push([col, row]);
  });
  c.add(dots(blank, t.levels[0], pitch * 0.7));
  // Dots sharing a start time share a group: far fewer animations to run.
  for (const [delay, byLook] of [...groups].sort((a, b) => a[0] - b[0])) {
    c.add(`<g class="${c.anim('fade', delay / 20)}">`);
    for (const [key, cells] of byLook) {
      const [step, size] = key.split(' ').map(Number);
      c.add(dots(cells, shades[step], pitch * 0.92 * size));
    }
    c.add('</g>');
  }

  const name = nameColumns(config.shortName);
  const cols = Math.max(41, name.length + 4);
  const rows = 11;
  const cell = 820 / cols;
  const size = cell * 0.82;
  const offset = Math.floor((cols - name.length) / 2);
  const top = 30 + (220 - rows * cell) / 2;
  const isLetter = (col, row) => row >= 2 && row <= 8 && ((name[col - offset] ?? 0) >> (row - 2)) & 1;
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      const [x, y] = [430 + col * cell, top + row * cell];
      c.rect(x, y, size, t.levels[0]);
      if (rand() > 0.5) c.rect(x, y, size, t.levels[1 + Math.floor(rand() * 3)], c.anim('noise', rand() * 0.6));
    }
  }
  for (let col = 0; col < cols; col++) {
    for (let row = 0; row < rows; row++) {
      if (!isLetter(col, row)) continue;
      const [x, y] = [430 + col * cell, top + row * cell];
      c.rect(x, y, size, t.levels[3], c.anim('pop', 1.5 + col * 0.04));
      c.rect(x, y, size, t.glow, c.anim('sweep', col * 0.04));
    }
  }
  c.text(430, 318, config.role, { size: 26, weight: 700, cls: c.anim('fade', 2.2) });
  c.rect(430, 347, 14, t.accent, c.anim('pop', 2.5));
  c.text(456, 360, config.location, { size: 20, fill: t.muted, cls: c.anim('fade', 2.5) });
  return c;
}

function about(t) {
  const step = 52;
  const n = config.about.length;
  const c = new Card(FULL, 100 + n * step, t, `About me: ${config.about.map((a) => `${a.message} (${a.date})`).join('; ')}`);
  c.heading('git log --graph --oneline');
  c.add(`<rect class="${c.anim('grow', 0.1)}" x="41" y="98" width="4" height="${(n - 1) * step}" fill="${t.levels[2]}"/>`);
  config.about.forEach(({ message, date }, i) => {
    const y = 98 + i * step;
    const at = 0.2 + i * 0.4;
    const cls = c.anim('fade', at + 0.1);
    c.rect(34, y - 9, 18, i ? t.levels[3] : t.levels[4], c.anim('pop', at));
    c.text(76, y + 7, createHash('sha1').update(message).digest('hex').slice(0, 7), { fill: t.accent, cls });
    let x = 180;
    if (!i) {
      c.text(x, y + 7, '(HEAD -> main)', { weight: 700, fill: t.accent, cls });
      x += 15 * 12;
    }
    c.text(x, y + 7, message, { cls, max: 1110 });
    c.text(FULL - 30, y + 7, date, { fill: t.muted, anchor: 'end', cls });
  });
  return c;
}

function stack(t) {
  const gap = 14;
  const h = 124;
  const rows = Math.ceil(config.stack.length / 8);
  const cols = Math.ceil(config.stack.length / rows); // up to 8, kept even between rows
  const w = (FULL - 60 - gap * (cols - 1)) / cols;
  const c = new Card(FULL, 76 + rows * (h + gap) + 16, t, `Stack: ${config.stack.map((s) => s.name).join(', ')}`);
  c.heading('ls ~/stack');
  config.stack.forEach((s, i) => {
    const x = 30 + (i % cols) * (w + gap);
    const y = 76 + Math.floor(i / cols) * (h + gap);
    c.add(`<g class="${c.anim('flip', 0.1 + i * 0.13)}"><rect x="${r1(x)}" y="${y}" width="${r1(w)}" height="${h}" rx="14" fill="${t.levels[0]}"/>`);
    c.add(icon(s.icon, x + w / 2 - 22, y + 22, 44, t.accent));
    c.text(x + w / 2, y + 100, s.name, { size: 17, anchor: 'middle' });
    c.add('</g>');
  });
  return c;
}

function stats(t) {
  const items = [['commits', data.commits], ['PRs', data.pullRequests], ['issues', data.issues], ['stars', data.stars], ['repos', data.repos]];
  const c = new Card(HALF, 372, t, `${data.sample ? 'Sample data. ' : ''}Stats: ${items.map(([k, v]) => `${v} ${k}`).join(', ')}`);
  c.heading('git stats', note('public, all time'));
  const blocks = (v) => (v > 0 ? Math.min(12, 1 + Math.round(Math.log10(v) * 3.3)) : 0);
  items.forEach(([label, value], i) => {
    const x = 34 + i * 116;
    const base = 318;
    const n = blocks(value);
    c.add(`<rect x="${x}" y="${base}" width="98" height="4" rx="2" fill="${t.levels[0]}"/>`);
    for (let k = 0; k < n; k++) {
      const fill = t.levels[1 + Math.min(3, Math.floor((k / 12) * 4))];
      c.add(`<rect class="${c.anim('drop', 0.1 + i * 0.15 + k * 0.12)}" x="${x}" y="${base - 17 - k * 17}" width="98" height="14" rx="3" fill="${fill}"/>`);
    }
    c.text(x + 49, base - n * 17 - 12, value.toLocaleString('en-US'), { size: 22, weight: 700, anchor: 'middle', cls: c.anim('fade', 0.3 + i * 0.15 + n * 0.12) });
    c.text(x + 49, base + 32, label, { size: 17, fill: t.muted, anchor: 'middle' });
  });
  return c;
}

// Whole percentages that add up to exactly 100.
function languageShares() {
  const all = Object.entries(data.languages).sort((a, b) => b[1] - a[1]);
  const top = all.slice(0, 5);
  const rest = all.slice(5).reduce((n, [, v]) => n + v, 0);
  if (rest) top.push(['Other', rest]);
  const total = top.reduce((n, [, v]) => n + v, 0);
  if (!total) return [];
  const shares = top.map(([name, v]) => ({ name, exact: (v / total) * 100, pct: Math.floor((v / total) * 100) }));
  let left = 100 - shares.reduce((n, s) => n + s.pct, 0);
  for (const s of [...shares].sort((a, b) => b.exact - b.pct - (a.exact - a.pct))) if (left-- > 0) s.pct++;
  return shares;
}
function languages(t) {
  const shares = languageShares();
  const c = new Card(HALF, 372, t, `${data.sample ? 'Sample data. ' : ''}Languages: ${shares.map((s) => `${s.name} ${s.pct}%`).join(', ') || 'none yet'}`);
  c.heading('languages', note('1 square = 1%'));
  const cells = shares.flatMap((s, i) => Array(s.pct).fill(t.languages[i]));
  for (let i = 0; i < 100; i++) {
    const [x, y] = [34 + (i % 10) * 28, 72 + Math.floor(i / 10) * 28];
    c.rect(x, y, 23, t.levels[0]);
    if (cells[i]) c.rect(x, y, 23, cells[i], c.anim('pop', 0.1 + i * 0.025));
  }
  shares.forEach((s, i) => {
    const y = 96 + i * 44;
    const cls = c.anim('fade', 0.3 + i * 0.3);
    c.rect(350, y - 15, 18, t.languages[i], cls);
    c.text(380, y, s.name.length > 14 ? `${s.name.slice(0, 13)}…` : s.name, { size: 18, cls });
    c.text(HALF - 30, y, s.exact < 1 ? '<1%' : `${s.pct}%`, { size: 18, fill: t.muted, anchor: 'end', cls });
  });
  return c;
}

function streak(t) {
  const { longest, current } = streaks(data.days);
  const c = new Card(FULL, 290, t, `${data.sample ? 'Sample data. ' : ''}${data.totalContributions} contributions in the past year. Current streak ${current.length} days, longest streak ${longest.length} days.`);
  c.heading('git log --since="1 year ago"', note('past year'));
  const pitch = 16.4;
  const first = new Date(`${data.days[0].date}T00:00:00Z`).getUTCDay();
  const pos = new Map(data.days.map((d, i) => [d.date, [30 + Math.floor((i + first) / 7) * pitch, 106 + ((i + first) % 7) * pitch]]));
  let lastLabel = -100;
  for (const d of data.days) {
    const [x, y] = pos.get(d.date);
    if (+d.date.slice(8) <= 7 && y === 106 && x - lastLabel > 40 && x < 860) {
      c.text(x, 94, MONTHS[+d.date.slice(5, 7) - 1], { size: 15, fill: t.muted });
      lastLabel = x;
    }
    c.rect(x, y, 13, t.levels[0]);
    if (d.level) c.rect(x, y, 13, t.levels[Math.min(d.level, 3)], c.anim('pop', ((x - 30) / pitch) * 0.025 + ((y - 106) / pitch) * 0.02));
  }
  // Keep the whole run under about 1.6s however long the streak is.
  const gap = Math.min(0.1, 1.6 / Math.max(1, longest.length));
  longest.forEach((d, i) => {
    const [x, y] = pos.get(d.date);
    c.add(`<rect class="${c.anim('pop', 1.7 + i * gap)}" x="${r1(x - 0.5)}" y="${r1(y - 0.5)}" width="14" height="14" rx="3" fill="${t.levels[4]}" stroke="${t.text}" stroke-width="1.5"/>`);
  });
  const days = (n) => `${n} day${n === 1 ? '' : 's'}`;
  [
    [data.totalContributions.toLocaleString('en-US'), 'contributions', range(data.days)],
    [days(current.length), 'current streak', range(current)],
    [days(longest.length), 'longest streak', range(longest)],
  ].forEach(([big, label, dates], i) => {
    const y = 106 + i * 62;
    const cls = c.anim('fade', 0.4 + i * 0.5);
    c.rect(918, y - 16, 16, i === 2 ? t.levels[4] : t.levels[3], cls);
    c.text(946, y, big, { size: 24, weight: 700, cls });
    c.text(946, y + 24, `${label}  ${dates}`, { size: 16, fill: t.muted, cls });
  });
  return c;
}

function projectsHeading(t) {
  const c = new Card(FULL, 76, t, 'Projects');
  c.heading('ls ~/projects');
  const rand = rng('projects');
  for (let i = 0; i < 24; i++) c.rect(FULL - 30 - (24 - i) * 20, 30, 16, t.levels[1 + Math.floor(rand() * 4)], c.anim('pop', 0.1 + i * 0.06));
  return c;
}

const LANGUAGE_DOTS = { Python: '#3572A5', JavaScript: '#F1E05A', TypeScript: '#3178C6', HTML: '#E34C26', CSS: '#663399', Java: '#B07219', Shell: '#89E051', C: '#555555', 'C++': '#F34B7D', Go: '#00ADD8', Rust: '#DEA584' };
function project(t, p) {
  const c = new Card(HALF, 232, t, `${p.name}: ${p.description} ${p.language}. ${p.tags.join(', ')}`);
  const rand = rng(p.name);
  for (let i = 0; i < 15; i++) {
    const level = Math.floor(rand() * 5);
    c.rect(HALF - 30 - (5 - (i % 5)) * 15, 28 + Math.floor(i / 5) * 15, 12, t.levels[level], level ? c.anim('pop', 0.1 + i * 0.06) : '');
  }
  c.text(30, 52, p.name, { size: 26, weight: 700, max: HALF - 115, cls: c.anim('fade', 0.1) });
  const lines = wrap(p.description, 52);
  if (lines.length > 3) { console.warn(`  ! ${p.name}: description is longer than 3 lines`); process.exitCode = 1; }
  lines.slice(0, 3).forEach((line, i) => c.text(30, 96 + i * 27, line, { size: 18, fill: t.muted, cls: c.anim('fade', 0.4 + i * 0.2) }));
  const cls = c.anim('fade', 1.1);
  c.add(`<circle class="${cls}" cx="38" cy="197" r="8" fill="${LANGUAGE_DOTS[p.language] ?? t.accent}"/>`);
  c.text(54, 203, p.language, { size: 17, cls });
  let x = 54 + p.language.length * 10.2 + 20;
  p.tags.forEach((tag, i) => {
    const w = tag.length * 9.6 + 22;
    c.add(`<g class="${c.anim('pop', 1.2 + i * 0.15)}"><rect x="${r1(x)}" y="182" width="${r1(w)}" height="30" rx="8" fill="${t.levels[0]}"/>`);
    c.text(x + 11, 202, tag, { size: 16, fill: t.accent });
    c.add('</g>');
    x += w + 10;
  });
  return c;
}

function link(t, l) {
  const c = new Card(300, 84, t, l.label);
  const width = 34 + 14 + l.label.length * 13.2;
  const x = (300 - width) / 2;
  c.add(`<g class="${c.anim('pop', 0.2)}">${icon(l.icon, x, 25, 34, t.accent)}</g>`);
  c.text(x + 48, 50, l.label, { size: 22, weight: 700, cls: c.anim('fade', 0.5) });
  return c;
}

function footer(t) {
  const c = new Card(FULL, 160, t, 'git push origin main. Everything up-to-date.');
  c.heading('git push origin main');
  for (let i = 0; i < 61; i++) {
    c.rect(30 + i * 20, 70, 16, t.levels[0]);
    c.rect(30 + i * 20, 70, 16, t.levels[1 + Math.min(3, Math.floor((i / 61) * 4))], c.anim('pop', 0.2 + i * 0.035));
  }
  c.text(30, 128, 'Everything up-to-date', { fill: t.muted, cls: c.anim('fade', 2.6) });
  return c;
}

// ---------- write everything ----------
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
const cards = {
  header, about, stack, stats, languages, streak, projects: projectsHeading,
  ...Object.fromEntries(config.projects.map((p) => [`project-${slug(p.name)}`, (t) => project(t, p)])),
  ...Object.fromEntries(config.links.map((l) => [`link-${slug(l.label)}`, (t) => link(t, l)])),
  footer,
};
// Cards named in "hide" in config.json are left out.
const HIDEABLE = ['about', 'stack', 'stats', 'languages', 'streak', 'footer'];
for (const name of config.hide ?? []) {
  if (!HIDEABLE.includes(name)) throw new Error(`Can't hide "${name}". Use: ${HIDEABLE.join(', ')}`);
  delete cards[name];
}
await rm(here('./cards/'), { recursive: true, force: true });
await mkdir(here('./cards/'), { recursive: true });
const alts = {};
for (const [name, draw] of Object.entries(cards)) {
  for (const [mode, theme] of Object.entries(THEMES)) {
    const card = draw(theme, mode);
    alts[name] = card.label;
    await writeFile(here(`./cards/${name}-${mode}.svg`), await card.render());
  }
}

const picture = (name, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${esc(alts[name])}"></picture>`;
const linked = (name, width, url) => `<a href="${esc(url)}">${picture(name, width)}</a>`;
const show = (name, width) => (cards[name] ? picture(name, width) : null);
const row = (...items) => `<p align="center">\n${items.join('\n')}\n</p>`;
const projectCards = config.projects.map((p) => linked(`project-${slug(p.name)}`, '49%', p.url));
const readme = [
  '<!-- Generated by profile/render.mjs. Edit profile/config.json instead. -->',
  row(picture('header', '100%')),
  cards.about && row(picture('about', '100%')),
  cards.stack && row(picture('stack', '100%')),
  (cards.stats || cards.languages) && row(...[show('stats', '49%'), show('languages', '49%')].filter(Boolean)),
  cards.streak && row(picture('streak', '100%')),
  row(picture('projects', '100%')),
  ...Array.from({ length: Math.ceil(projectCards.length / 2) }, (_, i) => row(...projectCards.slice(i * 2, i * 2 + 2))),
  row(...config.links.map((l) => linked(`link-${slug(l.label)}`, '23%', l.url))),
  cards.footer && row(picture('footer', '100%')),
].filter(Boolean).join('\n\n');
await writeFile(here('../README.md'), `${readme}\n`);
console.log(`Drew ${Object.keys(cards).length * 2} cards with ${data.sample ? 'sample' : 'real'} data.`);
