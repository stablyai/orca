// slow.mjs BUNDLE HOME COPY KIND [gateMs|none]: one app session's daemon start through the real launchDaemonChild. KIND: real, or a stand-in for Bun in HOME/fake/KIND. Prints one line.
import fs from 'node:fs'
const [, , bundle, home, copy, kind, gate = '39000'] = process.argv
const m = await import(bundle),
  ud = `${home}/ud`,
  version = '1.4.900'
fs.mkdirSync(`${ud}/run`, { recursive: true, mode: 0o700 })
fs.writeFileSync(
  `${ud}/bun-aot-staged-helpers-policy-stable.json`,
  JSON.stringify({
    revision: 9000,
    helpers: Object.fromEntries(
      ['linux-daemon-appimage-v4', 'linux-daemon-appimage-arm64-v4'].map((n) => [
        n,
        { rolloutPercent: 0 }
      ])
    )
  })
)
m.setAppEnvironment({
  getPath: (n) => (n === 'userData' ? ud : home),
  getAppPath: () => copy,
  getVersion: () => version,
  isPackaged: () => true,
  onWillQuit() {},
  exit() {},
  getAppMetrics: () => []
})
const events = []
m.setBunAotRuntimeHealthSink({ isEnabled: () => true, track: (e) => events.push(e) > 0 })
process.env.APPDIR = copy
const mount = `${copy}/resources/app.asar.unpacked/out/main/daemon-entry.js`
await m.prepareStagedBunAotHelpers({
  userDataPath: ud,
  appVersion: version,
  resourcesPath: `${copy}/resources`,
  isPackaged: true,
  enrollment: 'opt_in',
  bucket: null,
  isOptedOut: () => false
})
const log = []
console.warn = (...a) => log.push(a.join(' ').split('\n')[0].slice(0, 160))
const root = kind === 'real' ? copy : `${home}/fake/${kind}`
const run = `${ud}/run`
fs.writeFileSync(`${run}/t`, 'tok', { mode: 0o600 })
const at = performance.now(),
  out = { bundle: bundle.split('/').at(-1), kind, gate }
const options = (generationRoot) => ({
  entryPath: mount,
  forkEntryPath: mount,
  extractedGeneration: {
    generationRoot,
    nodePath: `${copy}/resources/node-runtime/bin/node`,
    entryPath: mount,
    identityPath: mount
  },
  userDataPath: ud,
  socketPath: `${run}/s`,
  tokenPath: `${run}/t`,
  pidPath: `${run}/p`,
  launchNonce: 'n',
  macosLoginSessionWatch: false,
  bunMayLoadUntilMs: gate === 'none' ? undefined : at + +gate
})
try {
  const d = await m.launchDaemonChild(options(root))
  out.ms = Math.round(performance.now() - at)
  out.runs = fs.readlinkSync(`/proc/${d.identity.pid}/exe`).split('/').at(-1)
  process.kill(d.identity.pid, 'SIGKILL')
} catch (e) {
  out.ms = Math.round(performance.now() - at)
  out.error = e.message.slice(0, 200)
}
await new Promise((r) => setTimeout(r, 300))
if (process.env.AGAIN) {
  for (const f of fs.readdirSync(run)) {
    if (f !== 't') {
      fs.rmSync(`${run}/${f}`, { recursive: true })
    }
  }
  const d = await m.launchDaemonChild(options(copy))
  out.again = fs.readlinkSync(`/proc/${d.identity.pid}/exe`).split('/').at(-1)
  process.kill(d.identity.pid, 'SIGKILL')
  await new Promise((r) => setTimeout(r, 300))
}
out.events = events.map((e) =>
  Object.fromEntries(
    Object.entries(e).filter(([k]) =>
      /runtime_mode|ready_ms|failure_ms|fallback_reason|failure_counted|after_slow/.test(k)
    )
  )
)
out.log = log
out.marks = fs.existsSync(`${ud}/runtime/bun-aot-failures`)
  ? fs.readdirSync(`${ud}/runtime/bun-aot-failures`)
  : []
console.log(JSON.stringify(out))
process.exit(0)
