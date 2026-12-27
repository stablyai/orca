'use strict'
// Starts one guarded Orca from the box folder and ends it again. Every refusal comes before anything is started.
// node launch.cjs --user-data-dir=<box>\runs\<name>\ud --sha=<40> --seconds=180
const path = require('path').win32
const M = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'machine.json'), 'utf8')), HOME = 'C:\\Users\\' + M.user
const Q = HOME + '\\' + M.box, SRC = Q + '\\src', GUARD = process.platform === 'win32' ? __dirname : Q + '\\guard', EXE = SRC + '\\node_modules\\electron\\dist\\electron.exe'
const OWN = /^qamove1[a-z]$/i
/** Reasons not to start; an empty list means go. */
function refusals(f) {
  const no = []; const ud = f.userDataDir
  if (!ud) no.push('no --user-data-dir')
  else if (!(ud.toLowerCase().startsWith(Q.toLowerCase() + '\\runs\\') && /^[a-z0-9-]+\\ud$/i.test(ud.slice(Q.length + 6))) || path.normalize(ud) !== ud) no.push('--user-data-dir is not runs\\<name>\\ud in the box')
  else if (f.runFolderExists) no.push('the run folder is already there, so the profile is not known to be empty')
  const set = Object.keys(f.env).filter((k) => /^ORCA_/i.test(k)); if (set.length) no.push('set in the environment: ' + set.join(', '))
  if (Object.keys(f.env).some((k) => /^(NODE_OPTIONS|ELECTRON_RUN_AS_NODE|WSLENV)$/i.test(k))) no.push('NODE_OPTIONS, ELECTRON_RUN_AS_NODE or WSLENV is set')
  if (!f.guardHashesOk) no.push('guard files are missing or are not the reviewed ones')
  if (!f.stubsOk) no.push('gh or glab is not my stub')
  if (!/^[0-9a-f]{40}$/.test(f.sha || '') || f.head !== f.sha) no.push('the checkout is not at --sha')
  if (!f.buildDone) no.push('the build is not finished')
  if (!(f.freeMb >= 6144)) no.push(`only ${f.freeMb} MB of memory free`)
  if (!f.running) no.push('could not list the running distros'); else { const other = f.running.filter((d) => !OWN.test(d)); if (other.length) no.push('running: ' + other.join(', ')) }
  if (!f.owner) no.push("the owner's Orca is not the recorded process"); if (f.mine.length) no.push('processes of mine are still there: ' + f.mine.join(', '))
  if (!(f.seconds >= 30 && f.seconds <= 600)) no.push('--seconds must be 30 to 600')
  return no
}
/** Environment of the app: a short allow list, never a copy of the user's. */
function appEnv(from, run) {
  const e = {}; for (const k of ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'OS', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'CommonProgramFiles', 'USERNAME', 'PUBLIC']) { const hit = Object.keys(from).find((x) => x.toLowerCase() === k.toLowerCase()); if (hit) e[k] = from[hit] }
  const h = run + '\\home', root = e.SystemRoot || 'C:\\Windows'
  return { ...e, PATH: [Q + '\\stub-bin', 'C:\\Program Files\\nodejs', 'C:\\Program Files\\Git\\cmd', root + '\\System32', root, root + '\\System32\\WindowsPowerShell\\v1.0'].join(';'), USERPROFILE: h, HOME: h, HOMEDRIVE: 'C:', HOMEPATH: h.slice(2), APPDATA: h + '\\AppData\\Roaming', LOCALAPPDATA: h + '\\AppData\\Local', TEMP: run + '\\tmp', TMP: run + '\\tmp', CLAUDE_CONFIG_DIR: h + '\\.claude', CODEX_HOME: h + '\\.codex', GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_CONFIG_NOSYSTEM: '1', GIT_SSH_COMMAND: 'false',
    // A dev build ignores --user-data-dir (configure-process.ts), and getPath('home') is the account's: this pair sets both.
    ORCA_E2E_USER_DATA_DIR: run + '\\ud', ORCA_E2E_HOME_DIR: h, ORCA_BACKGROUND_LAUNCH: '1', ORCA_USE_RUST_PTY_HOST: '0', ORCA_USE_RUST_WATCHER: '0', ORCA_DISABLE_BUN_AOT_RUNTIME: '1', NODE_OPTIONS: `--require=${(GUARD + '\\guard.cjs').replace(/\\/g, '/')}`, QA_GUARD_DRIVES: M.drives, QA_GUARD_LOG: run + '\\guard.jsonl' }
}
/** Options are exact: a mistyped --check must never start the app. */
const badArgs = (a) => a.filter((x, i) => !(x === '--check' || /^--(user-data-dir|sha|seconds)=./.test(x)) || a.indexOf(x) !== i)
/** This process and its own parents, by pid and start time. A parent never starts after its child, so a reused pid ends the chain. */
function self(procs, pid) { const out = []; let p = procs.find((x) => x.pid === pid); while (p && !out.includes(p)) { out.push(p); const c = p; p = procs.find((x) => x.pid === c.ppid && x.pid !== c.pid && x.at > 0 && x.at <= c.at) } return out }
/** Processes of an earlier run: they name a folder of the box, and are not this launcher or a parent of it. */
function leftovers(procs, pid) { const me = self(procs, pid); return procs.filter((p) => !me.includes(p) && ['runs', 'src', 'guard\\preflight'].some((d) => (p.cl || '').toLowerCase().includes(`${Q}\\${d}\\`.toLowerCase()))) }
/** What must be the same before and after. */
function changed(a, b) { const no = []; if (JSON.stringify(a.owner) !== JSON.stringify(b.owner)) no.push("the owner's Orca"); if (a.lxss !== b.lxss) no.push('registered distros or the default'); if (a.wslconfig !== b.wslconfig) no.push('.wslconfig'); if (a.homes !== b.homes) no.push('the list of project folders'); for (const k of new Set([...Object.keys(a.registry), ...Object.keys(b.registry)])) if (!a.registry[k] || a.registry[k] !== b.registry[k]) no.push('registry ' + k); return no }
/** Names and write times in the owner's folders. The owner's own programs write there too: something to look at, not a failure. */
function lookAt(a, b) { const out = []; for (const d of Object.keys(a)) { const was = new Map(a[d].map((x) => [x.n, x.t])), is = new Map((b[d] || []).map((x) => [x.n, x.t])); for (const n of new Set([...was.keys(), ...is.keys()])) if (was.get(n) !== is.get(n)) out.push(`${d}\\${n} ${!was.has(n) ? 'new' : !is.has(n) ? 'gone' : 'written'}`) } return out }
/** What the preflight must have said, word for word. */
const PREFLIGHT = 'main: share refused, owner folder refused, owner folder promise refused, owner folder original-fs refused, program refused, foreign pipe refused, own pipe open, shell refused, app call refused; child: guarded, owner folder refused, program refused'
/** Open TCP ports of mine that others could reach. Chromium's own count too; the guard doesn't see those. */
const notLoopback = (ports) => ports.filter((x) => x.k === 'tcp' && !/^(127\.|::1$)/.test(x.a)).map((x) => `${x.a}:${x.p} of pid ${x.id}`)
/** Every refusal, equal ones counted once; long numbers and hashes don't make a difference. */
function grouped(list) { const m = new Map(); for (const x of list) { const k = `${x.why} | ${x.what}`.replace(/-v\d+-[0-9a-f]{12}/g, '-vN-#').replace(/\d{4,}/g, '#'); m.set(k, (m.get(k) || 0) + 1) } return [...m].sort((a, b) => b[1] - a[1]) }
/** Reads the guard's own log. Allowed distro calls can only name qamove1*, everything else is a refusal. */
function readGuard(text) { const l = text.split('\n').filter(Boolean).map((x) => JSON.parse(x)); return { processes: l.filter((x) => x.k === 'guarded').length, profile: l.filter((x) => x.k === 'path' && x.why === 'userData').map((x) => x.what), listening: [...new Set(l.filter((x) => x.k === 'listening').map((x) => `${x.why.replace(/-[0-9a-f]{12}$/, '-#')}${x.what ? ' on ' + x.what : ''}`))], wsl: l.filter((x) => (x.k === 'child-unguarded' && /wsl/i.test(`${x.why} ${x.what}`))).map((x) => `${x.t} ${x.who} ${x.what}`), refused: l.filter((x) => x.k === 'refused'), unguarded: l.filter((x) => x.k === 'child-unguarded').reduce((o, x) => { o[x.why] = (o[x.why] || 0) + 1; return o }, {}) } }
module.exports = { refusals, appEnv, badArgs, notLoopback, self, leftovers, changed, lookAt, grouped, readGuard, PREFLIGHT }

if (require.main === module) (async () => {
  const fs = require('fs'), cp = require('child_process'), crypto = require('crypto'), os = require('os'); const bad = badArgs(process.argv.slice(2)); if (bad.length) { console.error('REFUSED unknown option: ' + bad.join(' ')); process.exit(1) }
  const checkOnly = process.argv.includes('--check'), arg = (n) => process.argv.slice(2).find((x) => x.startsWith(`--${n}=`))?.slice(n.length + 3)
  const userDataDir = arg('user-data-dir'), sha = arg('sha'), seconds = Number(arg('seconds') ?? 180), run = userDataDir ? path.dirname(userDataDir) : null, sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const log = (s) => { const l = `${new Date().toISOString()} ${s}`; console.log(l); fs.appendFileSync(Q + '\\launch.log', l + '\n') }
  const ps = (c) => { const r = cp.spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', c], { encoding: 'utf8', maxBuffer: 1e8, timeout: 60000, windowsHide: true }); if (r.status !== 0) throw new Error('powershell: ' + String(r.stderr).slice(0, 200)); return r.stdout }
  const W = require('./watch-app.cjs'), procs = W.listProcesses
  const running = () => { const r = cp.spawnSync('C:\\Windows\\System32\\wsl.exe', ['--list', '--running', '--quiet'], { timeout: 8000, windowsHide: true }); if (r.error || r.signal) return null; const t = require(GUARD + '\\watch-app.cjs').parseRunning(Buffer.concat([r.stdout, r.stderr]).toString('latin1')); return r.status === 0 || !t.length || /no running|WSL_E_/i.test(t.join(' ')) ? t.filter((x) => !/ |WSL_E_/.test(x)) : null }
  const owner = (p) => { if (M.rehearsal === true && M.owner === null) return ['none on this runner']; const o = p.find((x) => x.pid === M.owner.pid && x.cl === M.owner.commandLine); return o && new Date(o.at).toISOString().startsWith(M.owner.startedUtc) ? [o.pid, o.at, o.cl] : null }
  const facts = (p) => ({ owner: owner(p), lxss: ps("$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Lxss'; (Get-ItemProperty $k).DefaultDistribution; Get-ChildItem $k | ? { $_.PSChildName -match '^\\{' } | % { $x=Get-ItemProperty $_.PSPath; \"$($_.PSChildName) $($x.DistributionName) $($x.BasePath) $($x.Flags)\" }"), wslconfig: fs.existsSync(HOME + '\\.wslconfig') ? hash(HOME + '\\.wslconfig') ?? 'unreadable' : 'none', homes: ps(`Get-ChildItem '${M.projects}' -Directory -Force | % Name`), registry: registry(), folders: folders() })
  // Hashes only: these keys can hold private values.
  const registry = () => Object.fromEntries(Object.entries({ orca: 'Software\\Classes\\orca', Run: 'Software\\Microsoft\\Windows\\CurrentVersion\\Run', Environment: 'Environment' }).map(([k, key]) => [k, crypto.createHash('sha256').update(ps(`$p='HKCU:\\${key}'; if(Test-Path $p){ @(Get-Item $p)+@(Get-ChildItem $p -Recurse) | % { $k=$_; $k.Name; $k.GetValueNames() | sort | % { "$_=$($k.GetValueKind($_)) $($k.GetValue($_,$null,'DoNotExpandEnvironmentNames') -join ',')" } } } else { 'none' }`)).digest('hex')]))
  const folders = () => Object.fromEntries(['AppData\\Roaming', '.claude', '.codex'].map((d) => [d, JSON.parse(ps(`ConvertTo-Json -Compress @(Get-ChildItem '${HOME}\\${d}' -Force -ErrorAction SilentlyContinue | % { [pscustomobject]@{n=$_.Name;t=$_.LastWriteTimeUtc.Ticks} })`) || '[]')]))
  const hash = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') } catch { return null } }, read = (f) => { try { return fs.readFileSync(f, 'utf8') } catch { return '' } }
  const want = JSON.parse(read(GUARD + '\\hashes.json') || '{}'), files = ['guard.cjs', 'guard-policy.cjs', 'watch-app.cjs', 'launch.cjs', 'preflight\\main.js', 'preflight\\child.js', 'preflight\\package.json', 'machine.json']
  const before = procs(), base = facts(before)
  const no = refusals({ userDataDir, runFolderExists: !!run && fs.existsSync(run), env: process.env, guardHashesOk: files.every((f) => want[f] && want[f] === hash(`${GUARD}\\${f}`)), stubsOk: ['gh', 'glab'].every((c) => want[c + '.exe'] && want[c + '.exe'] === hash(`${Q}\\stub-bin\\${c}.exe`)), sha, head: read(SRC + '\\.git\\HEAD').trim(), buildDone: /DONE\s*$/.test(read(Q + '\\build.log')) && fs.existsSync(SRC + '\\out\\main\\index.js'), freeMb: Number(ps('[int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1024)')), running: running(), owner: base.owner, mine: leftovers(before, process.pid).map((p) => `${p.name} ${p.pid}`), seconds })
  if (no.length) { for (const x of no) log('REFUSED ' + x); process.exit(1) } if (checkOnly) { log('CHECK ONLY: would start'); process.exit(0) }
  for (const d of ['ud', 'home\\AppData\\Roaming', 'home\\AppData\\Local', 'home\\.claude', 'home\\.codex', 'tmp']) fs.mkdirSync(`${run}\\${d}`, { recursive: true }); if (M.autoRunFile) fs.writeFileSync(`${run}\\home\\${M.autoRunFile}`, '@rem\r\n'); fs.writeFileSync(run + '\\home\\.gitconfig', '[user]\n\tname = qa\n\temail = qa@example.invalid\n')
  const env = appEnv(process.env, run)
  fs.writeFileSync(run + '\\before.json', JSON.stringify(base)) // stays on this machine
  // Electron itself must load the guard: a tiny app with no window, same environment.
  const pre = cp.spawnSync(EXE, [GUARD + '\\preflight', `--user-data-dir=${run}\\preflight-ud`], { cwd: run, env: { ...env, QA_GUARD_LOG: run + '\\preflight.jsonl', QA_PREFLIGHT: run + '\\preflight.txt' }, timeout: 40000, windowsHide: true, encoding: 'utf8' }); const said = read(run + '\\preflight.txt')
  if (said !== PREFLIGHT) { log(`REFUSED the guard is not loaded in Electron: exit ${pre.status}, ${said ? 'it said: ' + said : String(pre.stderr).slice(0, 300)}`); process.exit(1) } log('preflight: ' + said)
  const again = running(); if (!again || again.some((d) => !OWN.test(d))) { log('REFUSED a distro runs now: ' + again); process.exit(1) }
  const f = fs.openSync(run + '\\app.log', 'a'), port = 20000 + Math.floor(Math.random() * 20000), app = cp.spawn(EXE, [SRC, `--remote-debugging-port=${port}`, `--user-data-dir=${userDataDir}`], { cwd: run, env, stdio: ['ignore', f, f], windowsHide: true }); const t0 = Date.now(); let known = [], root = null, why = null; const seenWsl = new Map()
  // Right after the app, and detached: Node ends its ordinary children when it dies, and the watcher has to outlive this process.
  const me = before.find((x) => x.pid === process.pid), w = cp.spawn(process.execPath, [GUARD + '\\watch-app.cjs', String(app.pid), String(t0), env.QA_GUARD_LOG, run + '\\watch.txt', run, String(t0 + (seconds + 60) * 1000), String(process.pid), String(me.at)], { stdio: 'ignore', windowsHide: true, detached: true })
  const expand = (k, p) => { const next = W.grow(k, p, { root: { pid: app.pid, at: t0 }, run, self: [process.pid, w.pid] }); for (const x of next) if (/^(wsl|wslhost|wslrelay|bash|ubuntu.*)\.exe$/i.test(x.name)) seenWsl.set(`${x.pid}|${x.at}`, `${x.name} parent ${x.ppid}: ${x.cl}`); return next }
  const collect = () => { known = expand(known, procs()); root ??= known.find((x) => x.pid === app.pid) ?? null }
  try {
    collect(); if (!root) throw new Error('the app is not in the process list'); log(`started pid ${root.pid} at ${root.at}, port ${port}, profile ${userDataDir}`); log(`watcher pid ${w.pid}`)
    let shot = 0; while (Date.now() - t0 < seconds * 1000) { await sleep(1000); collect()
      if ((fs.statSync(env.QA_GUARD_LOG, { throwIfNoEntry: false })?.size ?? 0) > 2e7) { why = 'the guard log is over 20 MB'; break }
      if (os.freemem() < 3072 * 1048576) { why = 'less than 3 GB of memory free'; break }
      if (app.exitCode !== null) { why = 'the app ended by itself, code ' + app.exitCode; break } if (w.exitCode !== null) { why = 'the watcher ended: ' + read(run + '\\watch.txt').split('\n').at(-2); break }
      if (Date.now() - t0 > 8000 && !read(env.QA_GUARD_LOG).includes(`"pid":${root.pid},`)) { why = 'no guarded line of the main process'; break }
      if (!shot && Date.now() - t0 > 60000) { shot = 1; try { const ports = JSON.parse(ps(`$ids=@(${known.map((k) => k.pid).join(',')}); ConvertTo-Json -Compress @(@(Get-NetTCPConnection -State Listen -EA 0 | ? { $ids -contains $_.OwningProcess } | % { [pscustomobject]@{k='tcp';a=$_.LocalAddress;p=$_.LocalPort;id=$_.OwningProcess} })+@(Get-NetUDPEndpoint -EA 0 | ? { $ids -contains $_.OwningProcess } | % { [pscustomobject]@{k='udp';a=$_.LocalAddress;p=$_.LocalPort;id=$_.OwningProcess} }))`)); log('OPEN PORTS ' + (ports.map((x) => `${x.k} ${x.a}:${x.p} pid ${x.id}`).join(', ') || 'none')); const open = notLoopback(ports); if (open.length) { why = 'reachable port: ' + open.join(', '); break } } catch (e) { log('ports not readable: ' + e.message) } try { const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5000) })).json()).find((x) => x.type === 'page'); const s = new WebSocket(page.webSocketDebuggerUrl); const png = await Promise.race([new Promise((r, j) => { s.onerror = j; s.onopen = () => s.send('{"id":1,"method":"Page.captureScreenshot"}'); s.onmessage = (m) => r(JSON.parse(m.data).result?.data) }), sleep(15000)]); s.close(); if (png) fs.writeFileSync(run + '\\shot.png', Buffer.from(png, 'base64')); log('screenshot ' + !!png + ' ' + page.url.slice(0, 80)) } catch (e) { log('no screenshot: ' + e.message) } } }
  } catch (e) { why = 'launcher error ' + e.message } finally {
    w.kill(); const ended = W.endAll({ list: procs, kill: W.killExact, expand, known, say: (x) => log('  ' + x), wait: W.wait }); known = ended.known; if (!ended.left || ended.left.length) app.kill() // by the handle this process holds
    const left = ended.left ? ended.left.map((k) => `${k.name} ${k.pid}`) : ['unknown, the process list was not readable']; const p = procs(), end = facts(p), g = readGuard(read(env.QA_GUARD_LOG)), diff = changed(base, end), look = lookAt(base.folders, end.folders); if (!g.profile.length || g.profile.some((x) => x.toLowerCase() !== userDataDir.toLowerCase())) why = `${why ? why + '; ' : ''}the app used another profile: ${g.profile.join(', ') || 'unknown'}`
    log(`ENDED ${why ?? 'after ' + seconds + ' s as planned'}; processes of mine left: ${left.join(', ') || 'none'}; seen ${known.length}`); log('CHANGED ' + (diff.join(', ') || 'nothing of the owner')); log(`LOOK AT IT ${look.length}`); for (const x of look) log('  ' + x); log('RUNNING DISTROS ' + running()); log(`GUARD ${g.processes} guarded processes, ${g.refused.length} refused; programs without a guard: ${JSON.stringify(g.unguarded)}`); for (const [x, n] of grouped(g.refused)) log(`  ${n}x ${x}`); log('LISTENING ' + (g.listening.join(', ') || 'nothing')); log(`WSL CALLS LET THROUGH ${g.wsl.length}`); for (const x of g.wsl) log('  ' + x); log(`WSL PROGRAMS SEEN IN MY TREE ${seenWsl.size}`); for (const x of seenWsl.values()) log('  ' + x); process.exit(why || left.length || diff.length ? 2 : 0) }
})()
