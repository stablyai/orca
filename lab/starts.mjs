// starts.mjs OUT ROUNDS COLD NAME=EXE...: spawn to ready for each helper alone, builds rotated.
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [, , out, rounds, cold, ...pairs] = process.argv
const builds = pairs.map((p) => p.split(/=(.*)/s))
const home = join(out, 'starthome')
const roles = {
  backend: ['backend-entry', { __orcaBackendIpc: 'parent', portIds: [1], data: { type: 'bootstrap', config: { protocol: 1, requiredCapabilities: ['usage'], services: ['usage'], build: 'lab', paths: { userData: join(home, 'ud') }, appPath: home, isPackaged: false } } }],
  scanner: ['session-scanner-service-entry', { type: 'init', protocol: 2, sessionParseCache: null, sessionSearch: null }],
  host: ['utility-worker-host-entry', null]
}
const base = process.platform === 'win32' ? Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(path|systemroot|windir|comspec|temp|tmp|pathext|systemdrive)$/i.test(k))) : { PATH: process.env.PATH, LANG: 'C.UTF-8' }
const one = (exe, [entry, first]) => new Promise((yes, no) => {
  const t = performance.now()
  const c = spawn(exe, ['--orca-internal-child', entry], { cwd: home, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'], env: { ...base, HOME: home, USERPROFILE: home, APPDATA: join(home, 'a'), LOCALAPPDATA: join(home, 'l'), BUN_OPTIONS: '--smol', ORCA_USER_DATA: join(home, 'ud'), ORCA_USER_DATA_PATH: join(home, 'ud'), ORCA_TELEMETRY_DISABLED: '1' } })
  let ms, err = ''
  const timer = setTimeout(() => { c.kill('SIGKILL'); no(new Error(`${entry} not ready: ${err}`)) }, 60_000)
  c.stderr.on('data', (d) => (err += d))
  c.on('message', (m) => { if (!ms && (m?.type === 'ready' || m?.data?.type === 'ready')) { ms = performance.now() - t; c.kill('SIGKILL') } })
  c.on('exit', () => { clearTimeout(timer); ms ? yes(ms) : no(new Error(`${entry} exited: ${err}`)) })
  c.on('error', no)
  if (first) c.send(first)
})
const all = []
for (let r = 0; r < Number(rounds); r++) for (const [role, spec] of Object.entries(roles)) for (let b = 0; b < builds.length; b++) {
  const [name, exe] = builds[(b + r) % builds.length]
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); mkdirSync(join(home, 'ud'), { recursive: true })
  if (cold === '1') execFileSync('sudo', ['sh', '-c', 'sync; echo 3 > /proc/sys/vm/drop_caches'])
  try { all.push({ r, role, name, ms: await one(exe, spec) }) } catch (e) { all.push({ r, role, name, error: String(e).slice(0, 400) }) }
}
writeFileSync(join(out, `starts-${cold === '1' ? 'cold' : 'warm'}.json`), JSON.stringify(all))
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1]
for (const role of Object.keys(roles)) console.log(cold === '1' ? 'cold' : 'warm', role, builds.map(([n]) => `${n} ${med(all.filter((x) => x.role === role && x.name === n && x.ms).map((x) => x.ms))?.toFixed(1)}`).join('  '))
