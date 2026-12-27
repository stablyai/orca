// Which held files does a workspace deletion notice, and what does it leave? Real Windows locks, real Git.
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, openSync, closeSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
const require = createRequire(import.meta.url)
const builds = { main: require('./held-main.cjs'), fixed: require('./held-fixed.cjs') }
const base = 'C:\\qaheld'
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const say = (...a) => console.log(...a)
const files = (d) => existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).map((e) => join(e.parentPath, e.name).slice(d.length + 1)).sort() : 'gone'
const brief = (f) => Array.isArray(f) && f.length > 12 ? f.length + ' files' : JSON.stringify(f)
rmSync(base, { recursive: true, force: true })
const repo = join(base, 'repo')
mkdirSync(join(repo, 'mid', 'deep'), { recursive: true })
git(repo, 'init', '-q', '-b', 'main')
git(repo, 'config', 'user.email', 'qa@example.invalid'); git(repo, 'config', 'user.name', 'qa'); git(repo, 'config', 'gc.auto', '0')
writeFileSync(join(repo, '.gitignore'), 'out/\n')
for (const f of ['a.txt', 'mid/a.txt', 'mid/held.txt', 'mid/deep/z.txt', 'zzz.txt']) writeFileSync(join(repo, f), f + '\n')
git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'base')
const ps = async (script) => {
  const p = spawn('pwsh', ['-NoProfile', '-Command', script + "; 'ready'; Start-Sleep 600"], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((r) => p.stdout.on('data', (d) => String(d).includes('ready') && r()))
  return async () => { p.kill(); await sleep(700) }
}
const share = (mode) => (w) => ps(`$f=[IO.File]::Open('${join(w, 'mid', 'held.txt')}','Open','Read','${mode}')`)
const cases = {
  'nothing held': async () => async () => {},
  'file open, no sharing': share('None'),
  'file open, read+write shared': share('ReadWrite'),
  'file open, delete shared (deletable)': share('ReadWrite,Delete'),
  'process working in a subfolder': async (w) => { const p = spawn('cmd', ['/k'], { cwd: join(w, 'mid', 'deep'), stdio: 'pipe' }); await sleep(500); return async () => { p.kill(); await sleep(500) } },
  'running program in an ignored folder': async (w) => { const exe = join(w, 'out', 'ping.exe'); copyFileSync('C:\\Windows\\System32\\PING.EXE', exe); const p = spawn(exe, ['-n', '600', '127.0.0.1'], { stdio: 'ignore', cwd: 'C:\\' }); await sleep(700); return async () => { p.kill(); await sleep(700) } },
  'loaded library in an ignored folder': async (w) => { const dll = join(w, 'out', 'lib.dll'); copyFileSync('C:\\Windows\\System32\\version.dll', dll); return ps(`Add-Type -Name K -Namespace Q -MemberDefinition '[DllImport("kernel32", CharSet=CharSet.Unicode)] public static extern System.IntPtr LoadLibraryW(string p);'; $h=[Q.K]::LoadLibraryW('${dll}'); if ($h -eq 0) { 'NOT LOADED' }`) },
  '40000 ignored files, one open and deletable': async (w) => { for (let i = 0; i < 40; i++) { mkdirSync(join(w, 'out', 'd' + i)); for (let j = 0; j < 1000; j++) writeFileSync(join(w, 'out', 'd' + i, 'f' + j), '') } const fd = openSync(join(w, 'out', 'd20', 'f500'), 'r'); return async () => { try { closeSync(fd) } catch {} } }
}
let n = 0
for (const [name, hold] of Object.entries(cases)) for (const [build, api] of Object.entries(builds)) {
  const w = join(base, 'w' + ++n)
  git(repo, 'worktree', 'add', '-q', '-b', 'b' + n, w); mkdirSync(join(w, 'out')); writeFileSync(join(w, 'out', 'keep.bin'), 'x')
  const release = await hold(w)
  const before = files(w).length
  const go = async () => { const t = Date.now(); try { await api.authorizeWindowsCheckout(repo, w, false, {}, true); await api.removeWindowsCheckout(repo, w, false, {}); return 'deleted ' + (Date.now() - t) + 'ms' } catch (e) { return JSON.stringify(e.message.slice(0, 260)) + ' ' + (Date.now() - t) + 'ms' } }
  say(`\n[${name}] ${build}`)
  say('  first:', await go()); const left = files(w); say('  left:', Array.isArray(left) ? left.length + ' of ' + before : left, brief(left))
  if (left !== 'gone') { say('  status:', JSON.stringify(git(w, 'status', '--porcelain'))) }
  await release()
  if (left !== 'gone') { say('  retry:', await go()); say('  left:', brief(files(w))) }
}
say('DONE')
