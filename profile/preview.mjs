// Local preview: README.md in light and dark at GitHub's README width.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const port = Number(process.env.PORT) || 4174;
const page = async (mode) => {
  let html = await readFile(new URL('README.md', root), 'utf8');
  // The browser follows the system theme, so pick the theme by hand here.
  html = html.replace(/<source[^>]*>/g, '');
  if (mode === 'dark') html = html.replaceAll('-light.svg', '-dark.svg');
  const dark = mode === 'dark';
  return `<!doctype html><meta charset="utf-8"><title>Profile preview (${mode})</title>
<style>body{margin:0;background:${dark ? '#0d1117' : '#fff'};font:16px/1.5 system-ui;color:${dark ? '#f0f6fc' : '#1f2328'}}
main{max-width:846px;margin:24px auto;padding:0 16px}p{margin:0 0 16px}img{max-width:100%;vertical-align:middle}nav a{color:inherit;margin-right:16px}</style>
<main><nav><p><a href="/dark">Dark</a><a href="/light">Light</a></p></nav>${html}</main>`;
};
createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  const card = path.match(/^\/profile\/cards\/([\w-]+\.svg)$/);
  try {
    if (card) {
      res.setHeader('content-type', 'image/svg+xml');
      res.end(await readFile(new URL(`profile/cards/${card[1]}`, root)));
    } else if (path === '/' || path === '/dark' || path === '/light') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end(await page(path === '/light' ? 'light' : 'dark'));
    } else res.writeHead(404).end();
  } catch {
    res.writeHead(500).end('Run "npm run render" first.');
  }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
