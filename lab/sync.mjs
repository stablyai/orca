// sync.mjs COPY VERSION OUT LABEL RUNS: time that the real resolveRunningCopyDaemonLaunch (sync.bundle.mjs) holds the thread in synchronous file calls. COPY: <cache>/<24 hex>/<24 hex>.
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { execFileSync } from 'node:child_process'
const [, , copy, version, out, label, runs] = process.argv
let calls = []
for (const k of Object.keys(fs).filter((k) => k.endsWith('Sync') && typeof fs[k] === 'function')) {
  const f = fs[k]
  const g = (...a) => {
    const t = performance.now()
    try {
      return f(...a)
    } finally {
      calls.push([k, String(a[0]).split('/').slice(-2).join('/'), performance.now() - t])
    }
  }
  fs[k] = Object.assign(g, f)
}
syncBuiltinESMExports()
process.env.APPDIR = '/tmp/.mount_gone'
process.env.APPIMAGE = '/tmp/gone.AppImage'
const m = await import('./sync.bundle.mjs')
const dir = await m.rememberRunningAppImageCopy(copy)
if (!dir) {
  throw new Error('the copy was not registered')
}
console.log = () => {}
const ask = () =>
  m.resolveRunningCopyDaemonLaunch({
    entryPath: '/tmp/.mount_gone/resources/app.asar.unpacked/out/main/daemon-entry.js',
    appVersion: version
  })
for (let i = 0; i < +runs; i++) {
  if (process.env.DROP) {
    execFileSync('sudo', ['sh', '-c', 'sync; echo 3 > /proc/sys/vm/drop_caches'])
  }
  calls = []
  const t = performance.now(),
    r = await ask()
  const row = {
    label,
    ok: r?.launch?.generationRoot === copy,
    syncMs: +calls.reduce((s, c) => s + c[2], 0).toFixed(3),
    allMs: +(performance.now() - t).toFixed(3),
    calls: calls.map((c) => `${c[0]} ${c[1]} ${c[2].toFixed(3)}`)
  }
  fs.appendFileSync(out, `${JSON.stringify(row)}\n`)
}
process.exit(0)
