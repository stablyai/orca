// LAB ONLY, uncounted: what Windows does with a copy and with a hard link of the Bun program. No app is started.
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { EXE, LAB, RUNTIME, alive, install, j, kill, need, ps, say, sleep, until } from './lib.mjs'
const DEFENDER = process.env.DEFENDER === 'on', OUT = 'C:\\wd3\\out', D = join(LAB, 'probe'), rows = []
fs.mkdirSync(OUT, { recursive: true }); fs.mkdirSync(D, { recursive: true })
const keep = (what, v) => { rows.push({ what, ...v }); fs.writeFileSync(join(OUT, 'probe.json'), JSON.stringify(rows)); say(what, j(v, 3000)) }
const script = (f) => { const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, f)], { encoding: 'utf8', windowsHide: true }); need(r.status === 0, r.stderr) }
const purge = () => script('purge.ps1')
const forget = () => { if (DEFENDER) { ps('Set-MpPreference -DisableRealtimeMonitoring $true; Start-Sleep 3; Set-MpPreference -DisableRealtimeMonitoring $false; Start-Sleep 5'); need(ps('(Get-MpComputerStatus).RealTimeProtectionEnabled') === 'True', 'protection') } purge() }
const ms = (t) => Math.round((performance.now() - t) * 10) / 10
const fresh = (k = 'f') => join(D, `${k}-${randomUUID().slice(0, 8)}.exe`)
const run = async (exe, args = ['--version'], env = {}) => {
  const t = performance.now(), c = spawn(exe, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }), call = ms(t)
  let out = ''; c.stdout.on('data', (x) => (out += x)); c.stderr.on('data', (x) => (out += x))
  const code = await new Promise((ok) => { c.on('close', ok); c.on('error', (e) => ok(e.code)) })
  return { call, done: ms(t), code, out: out.trim().slice(0, 60) }
}
const node = { ELECTRON_RUN_AS_NODE: '1' }, runNode = (exe) => run(exe, ['-e', '0'], node)
const hash = async (f, size) => { const t = performance.now(), h = createHash('sha256'); for await (const x of fs.createReadStream(f, size ? { highWaterMark: size } : {})) h.update(x); h.digest('hex'); return ms(t) }
const time = async (f) => { const t = performance.now(); await f(); return ms(t) }
const attempt = (name, f) => { try { return `${name}: ok ${j(f() ?? '', 200)}` } catch (e) { return `${name}: ${e.code ?? e.message}` } }

const inst = install(process.env.SETUP); need(inst.exit === 0, j(inst))
say('sizes', fs.statSync(RUNTIME).size, fs.statSync(EXE).size)
// 1 hashing: same file, read in different piece sizes, by the app's own Node
for (let i = 0; i < 3; i++) for (const s of [0, 1 << 18, 1 << 20, 1 << 22]) {
  const r = spawnSync(EXE, ['-e', `const fs=require('fs'),c=require('crypto');(async()=>{const t=performance.now(),h=c.createHash('sha256');let n=0,u=0;for await(const x of fs.createReadStream(${JSON.stringify(RUNTIME)},${s ? `{highWaterMark:${s}}` : '{}'})){const a=performance.now();h.update(x);u+=performance.now()-a;n++}h.digest('hex');console.log(JSON.stringify({ms:performance.now()-t,sha:u,n}))})()`], { env: { ...process.env, ...node }, encoding: 'utf8', windowsHide: true })
  keep('hash', { piece: s || 65536, ...JSON.parse(r.stdout || '{}'), err: r.stderr.slice(0, 200) })
}
// 2 first start of a new file
for (let i = 0; i < 4; i++) for (const how of ['bun copy, hashed', 'bun copy', 'bun link, source run before', 'bun link, source not run since', 'bun copy, opened first', 'node copy'].map((x, k, a) => a[(k + i) % a.length])) {
  forget()
  const f = fresh(), v = {}
  if (how === 'node copy') { await runNode(EXE); v.copy = await time(() => fs.promises.copyFile(EXE, f)); v.run = await runNode(f); v.again = await runNode(f) } else {
    if (/source run/.test(how)) v.source = await run(RUNTIME)
    if (/link/.test(how)) v.link = await time(() => fs.promises.link(RUNTIME, f))
    else { const tmp = `${f}.tmp`; v.copy = await time(() => fs.promises.copyFile(RUNTIME, tmp)); if (/hashed/.test(how)) v.hash = await hash(tmp); await fs.promises.rename(tmp, f) }
    if (/opened/.test(how)) v.open = await time(async () => { const h = await fs.promises.open(f); await h.read(Buffer.alloc(4096), 0, 4096, 0); await h.close() })
    v.run = await run(f); v.again = await run(f)
  }
  keep('first start', { how, round: i, ...v }); await sleep(300); fs.rmSync(f, { force: true, maxRetries: 10, retryDelay: 300 })
}
// 3 the same file later: after a restart (file cache emptied; with and without Defender's memory of files)
const copies = { bun: fresh('bun'), node: fresh('node'), link: fresh('link') }
fs.copyFileSync(RUNTIME, copies.bun); fs.copyFileSync(EXE, copies.node); fs.linkSync(RUNTIME, copies.link)
await run(copies.bun); await runNode(copies.node); await run(copies.link)
for (let i = 0; i < 4; i++) for (const how of ['purge', 'forget']) for (const k of ['bun', 'node', 'link', 'bun read first', 'bun opened first'].map((x, n, a) => a[(n + i) % a.length])) {
  how === 'purge' ? purge() : forget()
  const f = copies[k.split(' ')[0]], v = {}
  if (/read/.test(k)) v.read = await hash(f, 1 << 20)
  if (/opened/.test(k)) v.open = await time(async () => { const h = await fs.promises.open(f); await h.read(Buffer.alloc(4096), 0, 4096, 0); await h.close() })
  keep('later start', { how, k, round: i, ...v, run: k === 'node' ? await runNode(f) : await run(f) })
}
// 4 which path Windows reports for a program started through a link, as the installer asks for it
const Q = `Add-Type 'using System; using System.Text; using System.Runtime.InteropServices; public class Q { [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool b, int p); [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern bool QueryFullProcessImageNameW(IntPtr h, uint f, StringBuilder s, ref int n); public static string G(int p) { var h = OpenProcess(0x1000, false, p); var s = new StringBuilder(1024); int n = 1024; QueryFullProcessImageNameW(h, 0, s, ref n); return s.ToString(); } }';`
const paths = (...pids) => ps(`${Q} ${pids.map((p) => `[Q]::G(${p}); (Get-CimInstance Win32_Process -Filter "ProcessId=${p}").ExecutablePath`).join(';')}`).split(/\r?\n/)
const long = async (exe) => { const c = spawn(exe, ['-e', 'setInterval(() => {}, 1000)'], { env: { ...process.env, BUN_BE_BUN: '1' }, stdio: 'ignore', windowsHide: true, detached: true }); c.unref(); await sleep(2500); return c.pid }
const src = (n) => { const d = join(D, n, 'resources'); fs.mkdirSync(d, { recursive: true }); const f = join(d, 'orca-runtime.exe'); fs.copyFileSync(RUNTIME, f); return f }
for (const order of ['installed first', 'link first']) {
  const s = src(`path-${order[0]}`), l = fresh('linked'); fs.linkSync(s, l)
  const both = order === 'installed first' ? [s, l] : [l, s], a = await long(both[0]), b = await long(both[1])
  keep('reported path', { order, started: both, alive: [alive(a), alive(b)], reported: paths(a, b) })
  for (const p of [a, b]) kill(p)
}
// 5 update, uninstall and clean-up while a program runs through the link, next to the same on a copy
for (const how of ['link', 'copy']) {
  const s = src(`busy-${how}`), l = fresh('held'); how === 'link' ? fs.linkSync(s, l) : fs.copyFileSync(s, l)
  const p = await long(l), r = []
  r.push(attempt('write into installed file', () => fs.closeSync(fs.openSync(s, 'r+'))))
  r.push(attempt('copy a new build over it', () => fs.copyFileSync(EXE, s)))
  r.push(attempt('rename installed file away and back', () => { fs.renameSync(s, `${s}.old`); fs.renameSync(`${s}.old`, s) }))
  r.push(attempt('rename its folder and back', () => { const d = join(s, '..'); fs.renameSync(d, `${d}-old`); fs.renameSync(`${d}-old`, d) }))
  r.push(attempt('NSIS-like cmd del', () => { const x = spawnSync('cmd.exe', ['/c', 'del', '/f', s], { encoding: 'utf8', windowsHide: true }); return [x.status, x.stderr.trim(), fs.existsSync(s)] }))
  r.push(attempt('delete installed file', () => { fs.rmSync(s, { force: true }); return fs.existsSync(s) }))
  r.push(attempt('put a new build there', () => { fs.copyFileSync(EXE, s); return fs.statSync(l).size === fs.statSync(RUNTIME).size }))
  r.push(attempt('delete the running name', () => { fs.rmSync(l); return fs.existsSync(l) }))
  keep('busy', { how, alive: alive(p), r }); kill(p)
}
// 6 when a link cannot be made: what the error is, and whether a copy still works
{
  const r = [], vhd = join(D, 'fat.vhd'), dp = join(D, 'dp.txt')
  fs.writeFileSync(dp, `create vdisk file="${vhd}" maximum=600 type=expandable\nselect vdisk file="${vhd}"\nattach vdisk\ncreate partition primary\nformat fs=fat32 quick\nassign letter=V\n`)
  r.push(spawnSync('diskpart.exe', ['/s', dp], { encoding: 'utf8', windowsHide: true }).status)
  const two = (name, a, b) => { r.push(attempt(`${name}: link`, () => fs.linkSync(a, b))); fs.rmSync(b, { force: true }); r.push(attempt(`${name}: copy`, () => fs.copyFileSync(a, b))) }
  two('other volume', RUNTIME, 'V:\\a.exe'); two('no hard links (FAT32)', 'V:\\a.exe', 'V:\\b.exe')
  const s = src('locked'), c = spawn('powershell.exe', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${s}','Open','ReadWrite','None'); 'held'; Start-Sleep 60`], { windowsHide: true })
  await new Promise((ok) => c.stdout.once('data', ok)); two('source locked', s, fresh('l')); kill(c.pid, true); await sleep(500)
  const ro = src('denied'); spawnSync('icacls.exe', [ro, '/deny', 'Everyone:(WA,WD)']); two('no right to change the source', ro, fresh('d'))
  keep('no link', { r })
}
await until('done', () => true); say('END'); process.exit(0)
