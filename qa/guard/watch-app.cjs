'use strict'
// Outside the app: every 3 s, lists running distros (that query can't start one) and my app's processes.
// Stops MY app only, never a distro, if a distro that isn't qamove1* runs, the list fails, a Node process of mine has no "guarded" line, the launcher is gone, or the deadline has passed.
const GRACE = 8000
const parseRunning = (s) => String(s).replace(/\0/g, '').split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !/no running distributions/i.test(x))
function tree(procs, root) { const top = procs.find((p) => p.pid === root.pid && Math.abs(p.at - root.at) < 1500); if (!top) return []; const out = [top]; for (let i = 0; i < out.length; i++) for (const p of procs) if (p.ppid === out[i].pid && p.at >= out[i].at && !out.includes(p)) out.push(p); return out }
const needsGuard = (p) => /^(electron|node|orca)\.exe$/i.test(p.name) && !/--type=(renderer|gpu-process|crashpad-handler|zygote)/.test(p.cl || '') && !/--type=utility.*--utility-sub-type=(network|storage|audio|video_capture|data_decoder|proxy_resolver|unzip|printing|on_device|chrome)\./.test(p.cl || '')
// Second proof beside the guard's log: a program that isn't on the list, unless git started it, ends the run.
const KNOWN = /^(electron|node|orca|git|cmd|powershell|pwsh|reg|where|icacls|wsl|wslhost|gh|glab|conhost|openconsole|werfault)(\.exe)?$/i
const unknown = (p, all) => !KNOWN.test(p.name) && !all.some((q) => q.pid === p.ppid && p.at >= q.at && /^(git|git-[\w-]+|sh|bash)\.exe$/i.test(q.name))
function decide({ procs, root, running, guarded, now }) {
  if (!running) return { stop: 'could not list running distros' }
  const foreign = running.filter((d) => !/^qamove1[a-z]$/i.test(d)); if (foreign.length) return { stop: `running: ${foreign.join(', ')}`, foreign }
  const bare = tree(procs, root).filter((p) => needsGuard(p) && now - p.at > GRACE && !(guarded.get(p.pid) >= p.at - 1500)); if (bare.length) return { stop: `no guarded line: ${bare.map((p) => `${p.name} ${p.pid}`).join(', ')}` }
  const mine = tree(procs, root), odd = mine.filter((p) => unknown(p, mine)); if (odd.length) return { stop: `program not on the list: ${odd.map((p) => `${p.name} ${p.pid}`).join(', ')}` }
  return { stop: null } }
/** My processes: what was mine before, the root (its command line names the run folder), whatever names the run folder, and children of mine. Once a parent has ended its pid may be somebody else's, so then a child also has to name my box folder. */
function grow(known, procs, { root, run, self = [] }) {
  const same = (a, b) => a.pid === b.pid && a.at === b.at, has = (p, dir) => (p.cl || '').toLowerCase().includes(dir.toLowerCase() + '\\'), box = run.split('\\').slice(0, -2).join('\\')
  const out = known.map((k) => ({ ...k, cl: k.cl ?? procs.find((p) => same(p, k))?.cl ?? null }))
  for (let more = true; more;) { more = false; for (const p of procs) { if (!(p.at > 0) || self.includes(p.pid) || out.some((k) => same(k, p))) continue
    const parents = out.filter((k) => k.pid === p.ppid && p.at >= k.at), alive = parents.some((k) => procs.some((x) => same(x, k)))
    if ((has(p, run) && p.at >= root.at - 1500) || alive || (parents.length && has(p, box))) { out.push({ ...p }); more = true } } }
  return out }
/** Of mine, what still runs: same pid, start time and command line. */
const alive = (known, procs) => known.filter((k) => procs.some((p) => p.pid === k.pid && p.at === k.at && (p.cl ?? null) === (k.cl ?? null)))
/** Ends my processes. Nothing is ended without a fresh list, a start time and a command line; without a list nothing is ended and that is said. */
function endAll({ list, kill, expand, known, say, wait, tries = 40 }) {
  let left = null, clean = 0, unread = 0
  for (let i = 0; i < tries; i++) { let procs; try { procs = list(); if (!Array.isArray(procs) || !procs.length) throw new Error('empty list') } catch (e) { if (!unread++) say('process list not readable, trying again: ' + String(e.message).slice(0, 120)); wait(3000); continue }
    known = expand(known, procs); left = alive(known, procs); if (!left.length) { if (++clean === 2) return { left: [], known }; wait(1000); continue }
    clean = 0; const sure = left.filter((k) => k.at > 0 && k.cl); if (sure.length) try { kill(sure) } catch (e) { say('ending failed: ' + String(e.message).slice(0, 120)) } wait(1500) }
  say(left === null ? 'the process list was never readable: ENDED NOTHING' : 'still there: ' + left.map((k) => `${k.name} ${k.pid}`).join(', ')); return { left, known } }
/** Gone: no process with that pid and start time. */
const launcherGone = (procs, l) => !procs.some((p) => p.pid === l.pid && p.at === l.at)
const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
/** The handle is opened first and held, so the pid can't change hands between the check and the end. */
const KILL = "$in=[Console]::In.ReadToEnd() | ConvertFrom-Json; foreach($x in $in){ $p=$null; try{ $p=[Diagnostics.Process]::GetProcessById([int]$x.pid); $null=$p.Handle; $at=([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds(); $cl=(Get-CimInstance Win32_Process -Filter \"ProcessId=$($x.pid)\").CommandLine; if($at -eq [int64]$x.at -and [string]::Equals($cl,[string]$x.cl,[StringComparison]::Ordinal)){ $p.Kill(); \"ended $($x.pid)\" } else { \"not mine any more $($x.pid)\" } }catch{ \"gone or not allowed $($x.pid)\" }finally{ if($p){ $p.Dispose() } } }"
function killExact(list) { const input = JSON.stringify(list.map(({ pid, at, cl }) => ({ pid, at, cl }))).replace(/[^\x20-\x7e]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')); const r = require('child_process').spawnSync(PS, ['-NoProfile', '-NonInteractive', '-Command', KILL], { input, encoding: 'utf8', timeout: 30000, windowsHide: true }); if (r.status !== 0) throw new Error('powershell ' + (r.error?.message ?? r.stderr)); return r.stdout.trim().split(/\r?\n/).filter(Boolean) }
function listProcesses() { const r = require('child_process').spawnSync(PS, ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | % { [pscustomobject]@{pid=$_.ProcessId;ppid=$_.ParentProcessId;name=$_.Name;cl=$_.CommandLine;at=$(if($_.CreationDate){([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}else{0})} } | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 1e8, timeout: 60000, windowsHide: true }); if (r.status !== 0) throw new Error('powershell ' + (r.error?.message ?? String(r.stderr).slice(0, 200))); return JSON.parse(r.stdout) }
const wait = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
module.exports = { parseRunning, tree, needsGuard, decide, grow, alive, endAll, launcherGone, killExact, listProcesses, wait }
if (require.main === module) {
  // node watch-app.cjs <app pid> <its start, ms> <guard log> <my log> <run folder> <deadline, ms> <launcher pid> <launcher start, ms>. Started detached: it has to outlive the launcher.
  const cp = require('child_process'), fs = require('fs'); const [, , pid, at, glog, out, run, end, lpid, lat] = process.argv; const root = { pid: +pid, at: +at }, launcher = { pid: +lpid, at: +lat }, how = { root, run, self: [process.pid, launcher.pid] }; const say = (s) => fs.appendFileSync(out, new Date().toISOString() + ' ' + s + '\n')
  const list = () => { const r = cp.spawnSync('C:\\Windows\\System32\\wsl.exe', ['--list', '--running', '--quiet'], { timeout: 8000, windowsHide: true }); if (r.error || r.signal) return null; const t = parseRunning(Buffer.concat([r.stdout, r.stderr]).toString('latin1')); return r.status === 0 || !t.length || /no running|WSL_E_/i.test(t.join(' ')) ? t.filter((x) => !/ |WSL_E_/.test(x)) : null }
  const guarded = () => { const m = new Map(); let t = ''; try { t = fs.readFileSync(glog, 'utf8') } catch {} for (const l of t.split('\n')) if (l.includes('"k":"guarded"')) { const o = JSON.parse(l); m.set(o.pid, Date.parse(o.t)) } return m }
  let n = 0, known = [], unread = 0; say(`watching ${pid}, launcher ${lpid}, until ${new Date(+end).toISOString()}`)
  if (!(root.pid > 0 && root.at > 0 && launcher.pid > 0 && launcher.at > 0 && +end > Date.now() && run)) { say('STOP bad arguments'); process.exit(5) }
  const stopAll = (why) => { say('STOP ' + why); const r = endAll({ list: listProcesses, kill: (l) => { for (const x of killExact(l)) say('  ' + x) }, expand: (k, p) => grow(k, p, how), known, say, wait }); say(r.left && !r.left.length ? 'stopped my app, nothing of mine left' : 'NOT ALL ENDED'); process.exit(r.left && !r.left.length ? 3 : 4) }
  const tick = () => { let stop = null; try { if (Date.now() > +end) stop = 'deadline'; else { try { process.kill(launcher.pid, 0) } catch (e) { if (e.code === 'ESRCH') stop = 'the launcher is gone' } }
    if (!stop) { const running = list(); if (!running || running.some((x) => !/^qamove1[a-z]$/i.test(x))) stop = decide({ running, procs: [], root }).stop
      else if (n++ % 3 === 0) { let p = null; try { p = listProcesses(); unread = 0 } catch (e) { say('process list not readable: ' + e.message.slice(0, 120)); if (++unread >= 3) stop = 'process list not readable three times' }
        if (p) { known = grow(known, p, how); if (launcherGone(p, launcher)) stop = 'the launcher is gone'; else if (!alive(known, p).length) { if (known.length || Date.now() - root.at > 30000) { say('app ended'); process.exit(0) } } else stop = decide({ procs: p, root: known.find((k) => k.pid === root.pid) ?? root, running, guarded: guarded(), now: Date.now() }).stop } } } } catch (e) { stop = 'watcher error ' + e.message.slice(0, 120) }
    if (stop) stopAll(stop); setTimeout(tick, 3000) }
  tick()
}
