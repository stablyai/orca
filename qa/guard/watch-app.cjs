'use strict'
// Outside the app: every 3 s, lists running distros (that query can't start one) and my app's processes.
// Stops MY app only, never a distro, if a distro that isn't qamove1* runs, the list fails, or a Node process of mine has no "guarded" line.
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
module.exports = { parseRunning, tree, needsGuard, decide }
if (require.main === module) {
  const cp = require('child_process'), fs = require('fs'); const [, , pid, at, glog, out] = process.argv; const root = { pid: +pid, at: +at }; const say = (s) => fs.appendFileSync(out, new Date().toISOString() + ' ' + s + '\n')
  const list = () => { const r = cp.spawnSync('C:\\Windows\\System32\\wsl.exe', ['--list', '--running', '--quiet'], { timeout: 8000, windowsHide: true }); if (r.error || r.signal) return null; const t = parseRunning(Buffer.concat([r.stdout, r.stderr]).toString('latin1')); return r.status === 0 || !t.length || /no running|WSL_E_/i.test(t.join(' ')) ? t.filter((x) => !/ |WSL_E_/.test(x)) : null }
  const procs = () => { const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | % { [pscustomobject]@{pid=$_.ProcessId;ppid=$_.ParentProcessId;name=$_.Name;cl=$_.CommandLine;at=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()} } | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 1e8, timeout: 20000, windowsHide: true }); return JSON.parse(r.stdout) }
  const guarded = () => { const m = new Map(); for (const l of fs.readFileSync(glog, 'utf8').split('\n')) if (l.includes('"k":"guarded"')) { const o = JSON.parse(l); m.set(o.pid, Date.parse(o.t)) } return m }
  say(`watching ${pid}`); let n = 0; let known = []
  const stopAll = (why) => { say('STOP ' + why); for (let i = 0; i < 3; i++) { let now; try { now = procs() } catch { now = null } const mine = now ? known.concat(tree(now, root)).filter((k) => now.some((p) => p.pid === k.pid && p.at === k.at && p.name === k.name)) : known; for (const p of mine) try { process.kill(p.pid) } catch {} } say('stopped my app'); process.exit(3) }
  const tick = () => { let d; try { const running = list(); if (!running || running.some((x) => !/^qamove1[a-z]$/i.test(x))) d = decide({ running, procs: [], root }); else if (n++ % 3 === 0) { const p = procs(); const t = tree(p, root); if (!t.length && !known.some((k) => p.some((q) => q.pid === k.pid && q.at === k.at))) { say('app ended'); process.exit(0) } for (const x of t) if (!known.some((k) => k.pid === x.pid && k.at === x.at)) known.push(x); d = decide({ procs: p, root, running, guarded: guarded(), now: Date.now() }) } } catch (e) { d = { stop: 'watcher error ' + e.message.slice(0, 120) } } if (d && d.stop) stopAll(d.stop); setTimeout(tick, 3000) }
  tick()
}
