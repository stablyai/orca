// node prep.mjs <repo>: real page bundle (decompressed) + in-page mock shell + real Swift files.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
const repo = process.argv[2]
const here = import.meta.dirname
const esbuild = await import(join(repo, 'node_modules/esbuild/lib/main.js'))
const stub = join(here, 'src/stubs.ts')
const r = await esbuild.build({
  entryPoints: [join(here, 'src/shell.ts')], bundle: true, write: false, format: 'iife', platform: 'browser', target: 'safari16',
  define: { 'process.env': '{"MOCK_WORKTREE_COUNT":"30"}' }, logLevel: 'error',
  plugins: [{ name: 'r', setup(b) {
    b.onResolve({ filter: /^node:/ }, () => ({ path: stub }))
    b.onResolve({ filter: /^@repo\// }, (a) => b.resolve('./' + a.path.slice(6), { resolveDir: repo, kind: a.kind }))
  } }]
})
function copyBundle(bundle, page) {
  rmSync(page, { recursive: true, force: true }); mkdirSync(join(page, 'assets'), { recursive: true })
  writeFileSync(join(page, 'shell.js'), r.outputFiles[0].text)
  const manifest = JSON.parse(readFileSync(join(bundle, 'manifest.json'), 'utf8'))
  for (const a of manifest.assets) {
    const bytes = a.brotliByteLength === undefined ? readFileSync(join(bundle, a.path)) : brotliDecompressSync(readFileSync(join(bundle, a.path + '.br')))
    writeFileSync(join(page, a.path), bytes)
  }
  return manifest
}
const manifest = copyBundle(join(repo, 'out/mobile-web'), join(here, 'page'))
if (process.argv[3]) copyBundle(process.argv[3], join(here, 'page-b'))
const ios = join(repo, 'mobile/modules/orca-mobile-web-shell/ios')
for (const f of ['MobileWebShellStatusBarTap', 'MobileWebShellBackEdgeSwipe', 'MobileWebShellBridge', 'MobileWebShellOrigin', 'MobileWebShellInteractiveKeyboardDismiss', 'MobileWebShellKeyboardAccessory']) {
  cpSync(join(ios, f + '.swift'), join(here, 'app', f + '.swift'))
}
console.log('shell', r.outputFiles[0].text.length, 'assets', manifest.assets.length)
