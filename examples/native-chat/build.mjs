import { build } from 'esbuild'
import { gzipSync } from 'node:zlib'
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
const root = import.meta.dirname
const output = process.argv[2] ?? resolve(root, 'inline-review.html')
const bundle = await build({
  absWorkingDir: root,
  entryPoints: ['inline-review.tsx'],
  bundle: true,
  minify: true,
  format: 'iife',
  jsx: 'automatic',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'eof'
})
const compressed = gzipSync(bundle.outputFiles[0].contents).toString('base64')
const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sample inline review</title>
<style>
body{margin:0;padding:12px;font:13px/1.5 var(--font-sans,system-ui);color:var(--foreground,#222);background:var(--background,#fff)}
#root{max-width:620px;--a2ui-column-gap:10px;--a2ui-font-family:var(--font-sans,system-ui);--a2ui-color-primary:var(--primary,#222);--a2ui-color-on-primary:var(--primary-foreground,#fff);--a2ui-color-surface:var(--card,#fff);--a2ui-color-on-surface:var(--foreground,#222)}
</style></head><body><div id="root"></div>
<script type="module">
// Bundled and compressed locally: no CDN, model call, server or network callback.
const bytes=Uint8Array.from(atob('${compressed}'),c=>c.charCodeAt(0));
const source=await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
const script=document.createElement('script');script.textContent=source;document.body.appendChild(script);
</script></body></html>`
if (Buffer.byteLength(html) >= 512 * 1024) {
  throw new Error('Inline artifact exceeds the Orca visual size limit')
}
await mkdir(dirname(resolve(output)), { recursive: true })
await writeFile(output, html)
console.log(`${output}: ${Buffer.byteLength(html)} bytes, all renderer assets inline`)
