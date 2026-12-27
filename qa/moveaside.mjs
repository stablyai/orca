// Does one rename of the workspace folder to a sibling name notice every program that would stop a deletion?
import { spawn, execFileSync } from 'node:child_process'
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
const base = 'C:\\qamove', say = (...a) => console.log(...a)
rmSync(base, { recursive: true, force: true }); mkdirSync(base)
const ps = async (script) => { const p = spawn('pwsh', ['-NoProfile', '-Command', script + "; 'ready'; Start-Sleep 600"], { cwd: 'C:\\', stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((r) => p.stdout.on('data', (d) => String(d).includes('ready') && r())); return async () => { p.kill(); await sleep(700) } }
const share = (mode) => (w) => ps(`$f=[IO.File]::Open('${join(w, 'mid', 'held.txt')}','Open','Read','${mode}')`)
const cwdIn = (sub) => async (w) => { const p = spawn('cmd', ['/k'], { cwd: join(w, sub), stdio: 'pipe' }); await sleep(500); return async () => { p.kill(); await sleep(500) } }
const nodeOpen = (sub) => async (w) => { const fd = openSync(join(w, sub), 'r'); return async () => closeSync(fd) }
const shell = (exe, args) => async (w) => { const p = spawn(exe, args, { cwd: w, stdio: 'pipe' }); await sleep(3000); return async () => { try { execFileSync('taskkill', ['/T', '/F', '/PID', String(p.pid)], { stdio: 'ignore' }) } catch {} await sleep(700) } }
const cases = {
  'nothing held': async () => async () => {},
  'file, no sharing': share('None'),
  'file, read+write shared': share('ReadWrite'),
  'file, delete shared': share('ReadWrite,Delete'),
  'file opened by a Node program': nodeOpen('mid\\held.txt'),
  'cmd working in the workspace folder': cwdIn('.'),
  'cmd working in a subfolder': cwdIn('mid\\deep'),
  'PowerShell working in the workspace folder': shell('pwsh', ['-NoProfile', '-NoExit', '-Command', '-']),
  'Git Bash working in the workspace folder': shell('C:\\Program Files\\Git\\bin\\bash.exe', ['-c', 'sleep 600; true']),
  'running program inside': async (w) => { const exe = join(w, 'out', 'ping.exe'); copyFileSync('C:\\Windows\\System32\\PING.EXE', exe); const p = spawn(exe, ['-n', '600', '127.0.0.1'], { stdio: 'ignore', cwd: 'C:\\' }); await sleep(700); return async () => { p.kill(); await sleep(700) } },
  'loaded library inside': async (w) => { const dll = join(w, 'out', 'lib.dll'); copyFileSync('C:\\Windows\\System32\\version.dll', dll); return ps(`Add-Type -Name K -Namespace Q -MemberDefinition '[DllImport("kernel32", CharSet=CharSet.Unicode)] public static extern System.IntPtr LoadLibraryW(string p);'; $h=[Q.K]::LoadLibraryW('${dll}'); if ($h -eq 0) { 'NOT LOADED' }`) },
  'junction to a shared folder': async (w) => { const t = join(base, 'shared'); mkdirSync(t, { recursive: true }); writeFileSync(join(t, 'keep.txt'), 'keep'); symlinkSync(t, join(w, 'link'), 'junction'); return async () => {} },
  'junction, a file open behind it': async (w) => { const t = join(base, 'shared'); symlinkSync(t, join(w, 'link'), 'junction'); return ps(`$f=[IO.File]::Open('${join(w, 'link', 'keep.txt')}','Open','Read','ReadWrite')`) },
  'folder watched recursively': async (w) => { const { watch } = await import('node:fs'); const x = watch(w, { recursive: true }); x.on('error', () => {}); await sleep(300); return async () => { x.close(); await sleep(300) } },
  'subfolder watched': async (w) => { const { watch } = await import('node:fs'); const x = watch(join(w, 'mid')); x.on('error', () => {}); await sleep(300); return async () => { x.close(); await sleep(300) } }
}
const count = (d) => existsSync(d) ? readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory()).length : 'gone'
const attempt = (f) => { const t = performance.now(); try { f(); return 'ok ' + (performance.now() - t).toFixed(1) + 'ms' } catch (e) { return e.code + ' ' + (performance.now() - t).toFixed(1) + 'ms' } }
let n = 0
const make = () => { const w = join(base, 'w' + ++n); mkdirSync(join(w, 'mid', 'deep'), { recursive: true }); mkdirSync(join(w, 'out')); for (const f of ['a.txt', 'mid\\held.txt', 'mid\\deep\\z.txt', 'out\\k.bin']) writeFileSync(join(w, f), f); return w }
for (const [name, hold] of Object.entries(cases)) {
  const w = make(), aside = w + '-aside', release = await hold(w)
  const same = attempt(() => renameSync(w, w)), moved = attempt(() => renameSync(w, aside))
  let del = '-', left = '-'
  const at = existsSync(aside) ? aside : w
  del = await rm(at, { recursive: true, force: true }).then(() => 'ok', (e) => e.code + ' ' + e.path?.replace(base, '')); await sleep(200); left = count(at)
  say(`[${name}] own name: ${same} | sibling name: ${moved} | then delete at ${at === aside ? 'aside' : 'its own path'}: ${del}, left ${left}`)
  await release(); rmSync(at, { recursive: true, force: true })
}
say('shared folder behind the junction still has', count(join(base, 'shared')), 'file')
// Cost in a big workspace: 120000 files in 1200 folders.
const big = make(); for (let i = 0; i < 1200; i++) { const d = join(big, 'out', 'p' + (i % 40), 'd' + i); mkdirSync(d, { recursive: true }); for (let j = 0; j < 100; j++) writeFileSync(join(d, 'f' + j), '') }
say('big: files', count(big))
const { default: held } = await import('./held-walk.cjs')
const walk = async () => { const t = performance.now(); const r = await held.assertNothingHeldOnWindows(big).then(() => 'nothing held', (e) => e.code); return r + ' ' + (performance.now() - t).toFixed(1) + 'ms' }
say('big, nothing open: sibling name and back', attempt(() => { renameSync(big, big + '-aside'); renameSync(big + '-aside', big) }), '| check in the PR', await walk())
const fd = openSync(join(big, 'out', 'p20', 'd620', 'f50'), 'r')
say('big, one file open and deletable: sibling name', attempt(() => { renameSync(big, big + '-aside'); renameSync(big + '-aside', big) }), '| check in the PR', await walk()); 
const fds = []; for (let i = 0; i < 1200; i += 12) fds.push(openSync(join(big, 'out', 'p' + (i % 40), 'd' + i, 'f1'), 'r'))
say('big, 101 files open and deletable: check in the PR', await walk()); for (const f of [fd, ...fds]) closeSync(f)
const rel = await ps(`$f=[IO.File]::Open('${join(big, 'out', 'p20', 'd620', 'f50')}','Open','Read','ReadWrite')`)
say('big, one file held: check in the PR', await walk()); await rel()
{ const t = performance.now(); await rm(big, { recursive: true, force: true }); say('big: the deletion itself', (performance.now() - t).toFixed(0) + 'ms') }
say('DONE')
