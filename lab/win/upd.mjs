// LAB ONLY: the real installer and uninstaller while terminals run on a hard-linked, a copied (today's) and a Node daemon. Rule: RULE.md
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { join, resolve } from 'node:path'
import * as L from './lib.mjs'
const { say, check, need, sleep, until, j, Orca, newProfile, APP, EXE, RUNTIME, ps, procs } = L
const ROUND = Number(process.env.ROUND ?? 1), OUT = 'C:\\wd3\\out', rows = []
fs.mkdirSync(OUT, { recursive: true })
const keep = (v) => { rows.push(v); fs.writeFileSync(join(OUT, 'upd.json'), JSON.stringify(rows)); say('RESULT', j(v, 6000)) }
const A = process.env.SETUP, B = process.env.SETUP_B, PROFILES = join(process.env.LOCALAPPDATA, 'Orca', 'daemon-host-profiles')
const profileDir = (o) => join(PROFILES, createHash('sha256').update(resolve(o.ud).toLowerCase()).digest('hex').slice(0, 16))
const Q = `Add-Type 'using System; using System.Text; using System.Runtime.InteropServices; public class Q { [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool b, int p); [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool QueryFullProcessImageNameW(IntPtr h, uint f, StringBuilder s, ref int n); public static string G(int p) { var h = OpenProcess(0x1000, false, p); var s = new StringBuilder(1024); int n = 1024; QueryFullProcessImageNameW(h, 0, s, ref n); return s.ToString(); } }';`
const imageOf = (pid) => ps(`${Q} [Q]::G(${pid})`)
const sha = (f) => (fs.existsSync(f) ? L.sha(f).slice(0, 16) : null)
const same = (a, b) => fs.existsSync(a) && fs.existsSync(b) && fs.statSync(a, { bigint: true }).ino === fs.statSync(b, { bigint: true }).ino
const fresh = (setup) => { const r = L.install(setup); need(r.exit === 0, j(r)); return { version: L.appVersion(), sha: sha(RUNTIME) } }
const helper = () => { const c = spawn(RUNTIME, ['-e', 'setInterval(() => {}, 1000)'], { env: { ...process.env, BUN_BE_BUN: '1' }, stdio: 'ignore', windowsHide: true, detached: true }); c.unref(); return c.pid }

const known = { A: fresh(A), B: fresh(B) }
say('versions', j(known)); need(known.A.sha !== known.B.sha, 'both versions hold the same Bun program')
const CASES = [
  ['update', A, B, {}], ['update, helper started first', A, B, { helper: 1 }], ['update, app left open', A, B, { open: 1 }],
  ['downgrade', B, A, {}], ['uninstall', A, null, {}], ['uninstall, helper started first', A, null, { helper: 1 }]
]
for (const [name, from, to, x] of ROUND % 2 ? CASES : CASES.toReversed()) for (const how of ['link', 'copy', 'node'].map((h, i, a) => a[(i + ROUND) % 3])) {
  if (how === 'node' && x.helper) continue
  const r = { name, how, runner: ROUND }, o = new Orca(newProfile(how === 'node' ? 'node' : 'bun'))
  let h
  await check(`${name} ${how}`, async () => {
    const start = fresh(from)
    if (how === 'link') { const t = join(profileDir(o), start.version, 'bun-aot', `orca-runtime-${start.sha}.exe`); fs.mkdirSync(join(t, '..'), { recursive: true }); fs.linkSync(RUNTIME, t) }
    if (x.helper) { h = helper(); await sleep(2500); need(L.alive(h), 'the helper ended') }
    await o.open()
    const ts = [await o.create('cmd.exe', 120000), await o.create('cmd.exe'), await o.create('powershell.exe', 120000)]
    const d = o.daemon(), file = d.exe, fam = o.family().map((p) => [p.pid, p.name])
    Object.assign(r, { from: start, kind: d.kind, wmiPath: d.exe, imagePath: imageOf(d.pid), linked: same(RUNTIME, file), installHelpers: procs().filter((p) => p.exe?.toLowerCase() === RUNTIME.toLowerCase()).map((p) => (p.cmd ?? '').slice(-80)), helper: h ? L.alive(h) : null })
    need(d.kind === (how === 'node' ? 'node' : 'bun'), j(d))
    if (!x.open) r.quit = await o.quit()
    need(L.alive(d.pid), 'the daemon ended before the installer ran')
    if (to) {
      r.install = L.install(to, ['--updated', '/S'])
      const want = to === A ? known.A : known.B
      r.installedRight = L.appVersion() === want.version && sha(RUNTIME) === want.sha
      r.daemonAlive = L.alive(d.pid); r.shells = fam.filter(([pid]) => L.alive(pid)).length + '/' + fam.length; r.oldProgramKept = r.daemonAlive && fs.existsSync(file)
      if (x.open) { o.app?.close().catch(() => {}); o.app = null }
      await o.open(); r.sameShells = []
      for (const t of ts) r.sameShells.push(!!(await o.find(t).catch(() => null)))
      r.after = (({ kind, version, live }) => ({ kind, version, live }))(o.daemon())
      r.good = r.install.exit === 0 && !r.install.blocked && r.installedRight && r.daemonAlive && r.sameShells.every(Boolean)
      await o.quit(); await o.stopDaemons()
    } else {
      const t = Date.now(), u = fs.readdirSync(APP).find((f) => /^uninstall.*\.exe$/i.test(f))
      r.uninstall = spawnSync(join(APP, u), ['/S'], { encoding: 'utf8', timeout: 300000 }).status
      await until('gone', () => !fs.existsSync(EXE) && !fs.existsSync(RUNTIME) && !L.alive(d.pid), 90000, 500).catch(() => {})
      await sleep(5000); r.seconds = Math.round((Date.now() - t) / 1000)
      r.left = { exe: fs.existsSync(EXE), runtime: fs.existsSync(RUNTIME), daemon: L.alive(d.pid), shells: fam.filter(([pid]) => L.alive(pid)), profiles: fs.existsSync(PROFILES) ? fs.readdirSync(PROFILES, { recursive: true }).slice(0, 10) : [] }
      r.good = !r.left.exe && !r.left.runtime && !r.left.daemon && !r.left.shells.length && !r.left.profiles.length
    }
    need(r.good, 'not good')
  })
  keep(r); if (h) L.kill(h); o.destroy(); await sleep(1500)
  fs.rmSync(PROFILES, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 })
}
// What a write through the profile's name does to the installed program, and where /allusers installs.
await check('write through the other name', () => {
  fresh(A); const out = {}
  for (const how of ['link', 'copy']) {
    const t = join('C:\\wd3', `w-${how}.exe`); how === 'link' ? fs.linkSync(RUNTIME, t) : fs.copyFileSync(RUNTIME, t)
    const b = sha(RUNTIME), fd = fs.openSync(t, 'r+'); fs.writeSync(fd, 'X', 1000); fs.closeSync(fd)
    out[how] = { installedChanged: sha(RUNTIME) !== b }; fs.rmSync(t)
  }
  keep({ name: 'write through', out }); return out
})
await check('/allusers', () => { const r = L.install(A, ['/S', '/allusers']); const v = { r, perUser: fs.existsSync(EXE), perMachine: fs.existsSync('C:\\Program Files\\Orca\\Orca.exe') }; keep({ name: 'allusers', ...v }); return v })
say(`RESULT good=${L.tally.good} bad=${L.tally.bad}`); process.exit(L.tally.bad ? 1 : 0)
