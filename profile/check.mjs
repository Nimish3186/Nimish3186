// Checks that every card is valid SVG and follows GitHub's rules for images.
import { readFile, readdir } from 'node:fs/promises';
import sharp from 'sharp';

const dir = new URL('./cards/', import.meta.url);
const readme = await readFile(new URL('../README.md', import.meta.url), 'utf8');
const files = (await readdir(dir)).filter((f) => f.endsWith('.svg'));
let total = 0;
const problems = [];
for (const file of files) {
  const svg = await readFile(new URL(file, dir), 'utf8');
  total += svg.length;
  try {
    await sharp(Buffer.from(svg)).png().toBuffer(); // the parser rejects broken XML
  } catch (e) {
    problems.push(`${file}: not valid SVG (${e.message})`);
  }
  if (/<script|<foreignObject|\son\w+=|:hover/i.test(svg)) problems.push(`${file}: has a script or hover`);
  if (/(?:href|src)="|url\((?!data:)|@import/i.test(svg)) problems.push(`${file}: loads an outside file`);
  if (!svg.includes('prefers-reduced-motion')) problems.push(`${file}: ignores reduced motion`);
  if (/NaN|undefined/.test(svg)) problems.push(`${file}: contains NaN or undefined`);
  if (!readme.includes(`profile/cards/${file}`)) problems.push(`${file}: not used in README.md`);
}
for (const [, path] of readme.matchAll(/profile\/cards\/([\w-]+\.svg)/g)) if (!files.includes(path)) problems.push(`README.md: ${path} is missing`);
if (/<img(?![^>]*alt="[^"]+)/.test(readme)) problems.push('README.md: an image has no alt text');
console.log(`${files.length} cards, ${Math.round(total / 1024)} KB in total`);
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('All checks passed.');
