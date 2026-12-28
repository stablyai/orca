// LAB ONLY. Loads one built file without running it (its copy starts with `return`) and prints what stays in memory. Runs in Node, in Electron as Node and in Electron's main process.
const m = require('node:module')
const fs = require('node:fs')
const { FILE, CACHE, NAME } = process.env
const M = (x) => Math.round(x / 104857.6) / 10
const used = () =>
  process.platform === 'linux'
    ? +fs.readFileSync('/proc/self/smaps_rollup', 'utf8').match(/Private_Dirty:\s+(\d+)/)[1] * 1024
    : process.memoryUsage().rss
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
async function main() {
  await wait(1000)
  if (CACHE) {
    m.enableCompileCache(CACHE)
  }
  const before = used(),
    t = performance.now()
  require(FILE)
  const ms = performance.now() - t
  await wait(3000)
  const h = process.memoryUsage()
  if (CACHE) {
    m.flushCompileCache()
  }
  await wait(500)
  fs.writeFileSync(
    process.env.OUT,
    JSON.stringify({
      ms: Math.round(ms),
      kept: M(used() - before),
      heap: M(h.heapUsed),
      tag: CACHE ? require('node:path').basename(m.getCompileCacheDir() ?? '') : ''
    })
  )
}
const electron =
  process.versions.electron && !process.env.ELECTRON_RUN_AS_NODE ? require('electron') : null
if (electron) {
  electron.app.dock?.hide()
  electron.app
    .whenReady()
    .then(main)
    .then(() => electron.app.exit(0))
} else {
  void main()
}
void NAME
