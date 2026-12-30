// Does a wsl.exe whose guest command never answers end by itself when the distro is stopped, and how fast? Bare wsl.exe calls, no Orca runs
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { verdict } from './mv.mjs'
import * as N from './no-node.mjs'
const { log, sleep } = q, { D, J, root } = N, iso = (x) => new Date(x).toISOString().slice(11, 23), WATCH = 60000
function loopScript() { const s = readFileSync(join(q.root, 'src/main/wsl/execution/wsl-command-loop.ts'), 'utf8'), m = s.match(/WSL_COMMAND_LOOP_SCRIPT = (\[[\s\S]*?\]\.join\('\\n'\))/); if (!m) throw new Error('SETUP: loop script not found'); return new Function('return ' + m[1])() }
const ENV = { WSL_UTF8: '1', ...Object.fromEntries(['SystemRoot', 'SystemDrive', 'PATH', 'Path', 'TEMP', 'TMP', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'USERNAME', 'ProgramFiles', 'ProgramData'].filter((k) => process.env[k]).map((k) => [k, process.env[k]])) }
/** one wsl.exe; `said` is its whole output, `ended` the time of its exit event */
function call(name, args) {
  const c = spawn('wsl.exe', ['-d', D, '--exec', 'sh', '-c', ...args], { windowsHide: true, env: ENV }), r = { name, pid: c.pid, c, said: '', ended: null, code: undefined }
  c.stdin.on('error', () => {}); for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { r.said += d }); c.on('error', (e) => { r.said += e; r.ended ??= Date.now() }); c.on('exit', (code, signal) => { r.code = code ?? signal; r.ended = Date.now() }); return r
}
const until = async (f, ms) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await sleep(20); return Boolean(f()) }
export const quiet = (file, args) => new Promise((ok) => { const c = spawn(file, args, { windowsHide: true, env: ENV }); let o = ''; for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { o += d }); const t = setTimeout(() => { o += ' [still running after 90 s]'; ok(o) }, 90000); c.on('error', (e) => { clearTimeout(t); ok(String(e)) }); c.on('exit', (code) => { clearTimeout(t); ok(`${o.replaceAll('\0', '').trim()} [exit ${code}]`) }) })
/** the wsl.exe processes below ours: the one in System32 may only start the real one */
export async function family(pids) { const o = await quiet('pwsh', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.Name -like 'wsl*' } | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.Name) $($_.ExecutablePath)" }`]), all = o.split(/\r?\n/).map((l) => l.match(/^(\d+) (\d+) (\S+) ?(.*)$/)).filter(Boolean).map((m) => ({ pid: +m[1], parent: +m[2], name: m[3], path: m[4] })), out = all.filter((p) => pids.includes(p.pid)); for (const p of out) out.push(...all.filter((k) => k.parent === p.pid && !out.includes(k))); return out }
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function once(script, how, frozen, n) {
  const marker = `__ORCA_WSL_EXEC_${randomUUID().replaceAll('-', '')}__`, loop = call('reused shell', [script, 'orca-wsl-exec-loop', marker]), direct = call('direct call', ['echo "pid $$"; sleep 600; echo done']), control = call('direct call, guest not stopped', ['echo "pid $$"; sleep 600; echo done']), all = [loop, direct, control]
  const ready = await until(() => loop.said.includes(marker + ' R') && /pid \d+/.test(direct.said) && /pid \d+/.test(control.said), 60000); if (!ready) { log(`${how} ${n}: not ready ${J(all.map((r) => r.said))}`); all.forEach((r) => r.c.kill()); return [] }
  const state = root(`p=$(pgrep -o -f ${marker}); kill -STOP $p ${direct.said.match(/pid (\d+)/)[1]}; sleep 0.3; for x in $p ${direct.said.match(/pid (\d+)/)[1]}; do awk '/^State/{print $2}' /proc/$x/status; done`).split('\n').join('')
  loop.c.stdin.write(Buffer.from('echo answered').toString('base64') + '\n'); await sleep(1500); const answered = loop.said.includes(marker + ' X '), tree = await family(all.map((r) => r.pid)); if (n === 1) log('processes ' + J(tree, 1500))
  let fr = null, resumed = null, out = ''
  if (frozen) { const ids = tree.map((p) => p.pid); fr = spawn('pwsh', ['-NoProfile', '-File', join(q.here, 'suspend.ps1'), '47', ids.join(',')], { windowsHide: true }); fr.stdout.on('data', (d) => { out += d; if (/resumed/.test(out)) resumed ??= Date.now() }); if (!await until(() => (out.match(/suspended/g) ?? []).length >= ids.length, 30000)) log(`not all were suspended: ${out}`) }
  const t0 = Date.now(), said = quiet('wsl.exe', how === 'shutdown' ? ['--shutdown'] : ['--terminate', D]); let took = null; const stop = said.then((o) => { took = Date.now() - t0; return o })
  if (frozen) { await until(() => resumed, 80000); await sleep(200) }
  const from = resumed ?? t0, kids = tree.filter((p) => !all.some((r) => r.pid === p.pid)), kidEnd = {}
  await until(() => { for (const k of kids) if (!kidEnd[k.pid] && !alive(k.pid)) kidEnd[k.pid] = Date.now(); return all.every((r) => r.ended) && kids.every((k) => kidEnd[k.pid]) }, WATCH)
  const stopSaid = await stop; await sleep(2000); const back = q.running().split(',').includes(D)
  const rows = all.map((r) => ({ what: r.name, how, frozen, n, stopToEnd: r.ended && r.ended - t0, resumeToEnd: resumed && r.ended ? r.ended - resumed : null, code: r.code, hung: r.name === 'direct call, guest not stopped' ? null : state === 'TT' && !answered }))
  log(`${how}${frozen ? ', wsl.exe frozen' : ''} ${n}: guest states ${state}, answered ${answered}; ${iso(t0)} stop took ${took} ms ${stopSaid.slice(0, 120)}; ${rows.map((r) => `${r.what} ${r.stopToEnd === null ? 'NOT ENDED' : r.stopToEnd + ' ms'}${frozen ? ` (${r.resumeToEnd} ms after the resume)` : ''} code ${r.code}`).join('; ')}; below them ${J(kids.map((k) => [k.name, kidEnd[k.pid] ? kidEnd[k.pid] - from : 'alive']))}; runs again ${back}${frozen ? '\n' + out.trim() : ''}`)
  for (const r of all) if (!r.ended) r.c.kill(); return rows.map((r) => ({ ...r, back, took, kidsLeft: kids.filter((k) => !kidEnd[k.pid]).length }))
}
export async function run(version) {
  app(); q.hold(D); if (version) { log(q.sh('pwsh', ['-NoProfile', '-File', join(q.here, 'wsl-version.ps1'), '2.6.3.0', '562c79aba6ce9b6e9170f069d31e3717f10d76dd8bfbee39b07eae0ca4a02ca0'], 900000)); if (!/2\.6\.3/.test(q.wsl('--version'))) return verdict('WSL 2.6.3 could be installed', null, q.wsl('--version').slice(0, 120)) }
  log(q.wsl('--version').slice(0, 120)); const script = loopScript(), rows = []; q.wsl('--terminate', D); await sleep(3000)
  for (const [frozen, count] of [[false, 15], [true, 5]]) for (const how of ['terminate', 'shutdown']) for (let n = 1; n <= count; n++) { try { rows.push(...await once(script, how, frozen, n)) } catch (e) { log(`THREW ${how} ${n} ${String(e.stack).slice(0, 500)}`) } await sleep(2000) }
  for (const frozen of [false, true]) for (const how of ['terminate', 'shutdown']) for (const what of ['reused shell', 'direct call', 'direct call, guest not stopped']) {
    const l = rows.filter((r) => r.frozen === frozen && r.how === how && r.what === what && r.hung !== false), ms = l.map((r) => (frozen ? r.resumeToEnd : r.stopToEnd)).filter((x) => x !== null), late = l.length - ms.filter((x) => x <= 15000).length, enough = l.length >= (frozen ? 3 : 10)
    verdict(`${how}, ${what}${frozen ? ', wsl.exe frozen at the stop' : ''}: ends by itself within 15 s ${frozen ? 'of the resume' : 'of the stop'}`, enough ? late === 0 : null, { count: l.length, longestMs: ms.length ? Math.max(...ms) : null, aliveAfter15s: late, codes: [...new Set(l.map((r) => r.code))], endedWhileFrozen: frozen ? ms.filter((x) => x < 0).length : undefined, distroRanAgain: l.filter((r) => r.back).length, childrenLeft: l.reduce((a, r) => a + r.kidsLeft, 0) })
  }
}
