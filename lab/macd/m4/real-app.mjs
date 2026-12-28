// SCRATCH, M4 Air: the published app as a real opted-in install on the live policy, hidden, in its own home and profile, beside the installed Orca.
// Runs from the test copy's own binary in Node mode. It signals only process numbers whose command line lies in the test folder.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const W = process.env.W
if (!/^\/Users\/m4air\/orca-macd-check$/.test(W ?? '')) throw new Error('wrong folder')
const [, , policyName = 'macos-daemon-v4'] = process.argv
const APP = join(W, 'r.noindex/app-new/Orca.app'), EXE = join(APP, 'Contents/MacOS/Orca')
const HOME = join(W, 'home'), UD = join(HOME, 'profile'), WORK = join(HOME, 'lab-project'), OUT = join(HOME, 'out')
const PORT = 9347, JOB = 'orca-macd-check-app', DOMAIN = `gui/${process.getuid()}`
const env = {
  HOME, USER: 'm4air', LOGNAME: 'm4air', SHELL: '/bin/zsh', LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR,
  ORCA_E2E_USER_DATA_DIR: UD, ORCA_E2E_HOME_DIR: HOME, ORCA_USER_DATA_PATH: UD,
  ORCA_BACKGROUND_LAUNCH: '1', ORCA_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1'
}
let bad = 0
const say = (...a) => { const l = `${new Date().toISOString().slice(11, 19)} ${a.join(' ')}`; console.log(l); appendFileSync(join(W, 'real-app.txt'), `${l}\n`) }
const verdict = (ok, name, d = '') => { if (!ok) bad++; say(`${ok ? 'PASS' : 'FAIL'} ${name}${d === '' ? '' : ` | ${String(d).replaceAll('\n', ' / ').slice(0, 500)}`}`); return ok }
const sh = (c) => spawnSync('/bin/bash', ['-c', c], { encoding: 'utf8', maxBuffer: 1 << 26 }).stdout.trim()
const until = async (f, ms, step = 500) => { const t = Date.now(); for (;;) { const v = await f(); if (v || Date.now() - t > ms) return v; await delay(step) } }
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const procs = () => sh('/bin/ps axww -o pid=,ppid=,args=').split('\n').map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter(Boolean).map((m) => ({ pid: +m[1], ppid: +m[2], args: m[3] })).filter((p) => p.args.includes(`${W}/`) && p.pid !== process.pid)
const mine = (pid) => { if (!procs().some((p) => p.pid === pid)) throw new Error(`${pid} is not from the test folder`); return pid }
const appPid = () => procs().find((p) => p.args.startsWith(`${EXE} `) && p.args.includes(`--remote-debugging-port=${PORT}`) && !p.args.includes('--type='))?.pid
const daemons = () => procs().filter((p) => /daemon-entry/.test(p.args) && p.args.includes('.sock') && !p.args.includes('daemon-relay-entry')).map((p) => ({ pid: p.pid, runtime: p.args.includes('--orca-internal-child') ? 'bun' : 'node', copy: p.args.startsWith(join(UD, 'daemon-host/macos/')), launchd: p.ppid === 1 && sh(`/bin/launchctl list | awk '$1==${p.pid}{print $3}'`) }))
const cli = (args) => { const r = spawnSync(join(APP, 'Contents/Resources/bin/orca'), args, { encoding: 'utf8', timeout: 60_000, env, cwd: WORK }); try { return JSON.parse(r.stdout) } catch { return { ok: false, raw: `${r.stdout}${r.stderr}`.slice(0, 300) } } }
const pages = () => fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).catch(() => [])
async function page(code) {
  const t = await until(async () => (await pages()).find((x) => x.type === 'page' && !/devtools/.test(x.url)), 60_000)
  if (!t) return { error: 'no page' }
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  const a = await new Promise((ok) => {
    const timer = setTimeout(() => ok({ error: 'no answer' }), 120_000)
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(timer); ok(m.result?.exceptionDetails ? { error: m.result.exceptionDetails.exception?.description ?? 'threw' } : { value: m.result?.result?.value }) } }
    ws.onclose = () => ok({ error: 'closed' })
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(async () => (${code}))()`, awaitPromise: true, returnByValue: true } }))
  })
  ws.close()
  return a
}
const front = () => sh(`/usr/bin/lsappinfo info -only pid "$(/usr/bin/lsappinfo front)" | grep -oE '[0-9]+'`)
async function open() {
  if ((await pages()).length) throw new Error('the debugging port is taken')
  const job = join(W, 'app.plist'), log = join(W, 'app-log.txt')
  sh(`/bin/launchctl bootout ${DOMAIN}/${JOB} 2>/dev/null; sleep 1`)
  writeFileSync(job, JSON.stringify({ Label: JOB, ProgramArguments: [EXE, `--remote-debugging-port=${PORT}`, '--password-store=basic', '--use-mock-keychain', '-ApplePersistenceIgnoreState', 'YES'], EnvironmentVariables: env, RunAtLoad: true, AbandonProcessGroup: true, ProcessType: 'Interactive', StandardOutPath: log, StandardErrorPath: log }))
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', job])
  const t = Date.now()
  execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, job])
  // The CLI could start another app if none answers, so the page comes first.
  const shown = await until(async () => appPid() && (await pages()).some((x) => x.type === 'page'), 120_000, 1000)
  if (!verdict(shown, 'the app starts', `${Date.now() - t} ms`)) throw new Error('no app')
  const ok = await until(() => cli(['status', '--json']).ok, 60_000, 1000)
  verdict(ok, 'its CLI answers')
  verdict(front() !== String(appPid()), 'it did not come to the front')
}
async function quit() { const p = appPid(); if (!p) return; process.kill(mine(p), 'SIGTERM'); verdict(await until(() => !alive(p), 40_000), 'the app quits', p); await delay(1500) }
const got = (n) => { try { return readFileSync(join(OUT, n), 'utf8').trim() } catch { return '' } }
const terms = {}
const type = (h, text) => cli(['terminal', 'send', '--terminal', h, '--text', text, '--enter', '--json']).ok
async function term(name) {
  const r = await until(() => { const x = cli(['terminal', 'create', '--worktree', `path:${WORK}`, '--title', name, '--json']); return x.ok ? x : (say('create', JSON.stringify(x).slice(0, 250)), null) }, 60_000, 3000)
  if (!r) return verdict(false, `terminal ${name} opens`)
  terms[name] = { handle: r.result.terminal.handle }
  await delay(1500)
  type(terms[name].handle, `echo $$ > ${join(OUT, name)}`)
  await until(() => got(name), 30_000)
  terms[name].pid = Number(got(name)) || 0
  verdict(terms[name].pid > 0, `terminal ${name} opens and runs what is typed`, got(name))
}
async function same(why) {
  for (const [name, t] of Object.entries(terms)) {
    const f = `${name}-again`
    rmSync(join(OUT, f), { force: true })
    const back = await until(async () => {
      const hit = (cli(['terminal', 'list', '--json']).result?.terminals ?? []).find((x) => x.title === name || x.handle === t.handle || x.customTitle === name)
      if (hit) t.handle = hit.handle
      type(t.handle, `echo $$ > ${join(OUT, f)}`)
      return until(() => got(f), 5000)
    }, 60_000, 2000)
    verdict(alive(t.pid) && Number(back) === t.pid, `${why}: terminal ${name} is the same shell and takes typing`, `was ${t.pid}, answers ${back || 'nothing'}`)
  }
}
const one = async (runtime) => { let d = []; await until(() => (d = daemons()).length === 1 && d[0].runtime === runtime, 60_000, 1000); verdict(d.length === 1 && d[0].runtime === runtime && d[0].copy && /^com\.stablyai\.orca\.terminal\./.test(d[0].launchd), `one daemon, on ${runtime}, owned by launchd, from the profile's copy`, JSON.stringify(d)); return d[0] ?? { pid: 0 } }
const memory = (pid) => sh(`/usr/bin/footprint -p ${pid} 2>/dev/null | grep -m1 -oi 'footprint: [0-9.]* .B'`)
const signed = (pid) => { const c = sh(`/usr/bin/codesign -dvvv +${pid} 2>&1`); verdict(/^Identifier=com\.stablyai\.orca$/m.test(c) && /TeamIdentifier=6CX3WHS9HZ/.test(c), 'the live daemon is signed as Orca', /CDHash=.*/.exec(c)?.[0]) }

try {
  if (procs().length) throw new Error(`already running: ${procs().map((p) => p.pid)}`)
  for (const d of [UD, WORK, OUT]) mkdirSync(d, { recursive: true, mode: 0o700 })
  const p = JSON.parse(readFileSync(join(W, 'profile.json'), 'utf8'))
  writeFileSync(join(UD, 'orca-data.json'), JSON.stringify({ ...p, settings: { telemetry: { ...p.settings.telemetry, optedIn: false } } }))
  sh(`cd ${WORK} && [ -d .git ] || (git init -q && git -c user.name=lab -c user.email=lab@example.invalid commit -q --allow-empty -m x)`)
  say('app', sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`), sh('sw_vers -productVersion'), 'port', PORT)
  await open()
  cli(['repo', 'add', '--path', WORK, '--json'])
  await term('before')
  say('node footprint', memory((await one('node')).pid))
  verdict(!sh(`ls ${UD}/daemon-host/macos/*/ready-for 2>/dev/null`), 'not opted in: no Bun helper')
  const set = await page('window.api.settings.set({ experimentalBunAotRuntime: true, experimentalBunAotRuntimeOptOut: false }).then((s) => s.experimentalBunAotRuntime)')
  verdict(set.value === true, 'opted in through the setting', JSON.stringify(set))
  let t = Date.now()
  const find = () => sh(`ls ${UD}/daemon-host/macos/*/ready-for 2>/dev/null`)
  let ready = await until(find, 180_000, 1000)
  say(ready ? `helper ready ${Date.now() - t} ms after opting in, without a restart` : 'no helper 3 minutes after opting in; restarting the app, as its dialog says')
  await quit(); await open(); await same('app reopened'); await one('node')
  if (!ready) { t = Date.now(); ready = await until(find, 240_000, 1000) }
  verdict(ready, 'the app fetched and checked the published helper by itself', `${Date.now() - t} ms`)
  const live = sh(`cat ${UD}/bun-aot-staged-helpers-policy-stable.json`)
  let policy = {}; try { policy = JSON.parse(live) } catch { /* shown below */ }
  verdict(policy.helpers?.[policyName]?.rolloutPercent === 0 && !policy.helpers[policyName].killSwitch, `the live policy, fetched by the app, has ${policyName} at 0 %`, live.slice(0, 400))
  verdict(!/quarantine/.test(sh(`/usr/bin/xattr -lr ${UD}/daemon-host/macos`)), 'no quarantine mark')
  const restart = async () => { const a = (await page('window.api.pty.management.restart()')).value; return a?.reason === 'confirmation-required' ? (await page(`window.api.pty.management.restart(${JSON.stringify(a.adoptedNonce)})`)).value : a }
  verdict((await restart())?.success, 'Restart terminals')
  delete terms.before
  await term('b1'); await term('b2')
  const bun = await one('bun'); signed(bun.pid); say('bun footprint', memory(bun.pid))
  type(terms.b1.handle, `n=0; while :; do n=$((n+1)); echo $n > ${join(OUT, 'tick')}; sleep 1; done`)
  await delay(4000); const a = Number(got('tick')); await delay(4000); verdict(Number(got('tick')) > a, 'a running loop goes on', `${a} then ${got('tick')}`)
  cli(['terminal', 'send', '--terminal', terms.b1.handle, '--text', '\x03', '--json'])
  await delay(1000); await same('after Ctrl-C')
  for (const n of [1, 2]) { await quit(); verdict(alive(bun.pid), 'the Bun daemon outlives the app'); await open(); await same(`Bun, reopened ${n}`); verdict((await one('bun')).pid === bun.pid, 'the same Bun daemon') }
  verdict(!sh(`ls ${UD}/runtime/bun-aot-failures 2>/dev/null`), 'no failure marker')
  say('bun footprint', memory(bun.pid))
} catch (e) { verdict(false, 'ended early', e.stack) } finally {
  await quit()
  sh(`/bin/launchctl bootout ${DOMAIN}/${JOB} 2>/dev/null`)
  for (const d of daemons()) { if (d.launchd) sh(`/bin/launchctl bootout ${DOMAIN}/${d.launchd}`); if (alive(d.pid)) process.kill(d.pid, 'SIGKILL') }
  await delay(1500)
  for (const x of procs()) { say('left over:', x.pid, x.args.slice(0, 120)) }
  say(`real app: ${bad ? `${bad} FAILED` : 'all passed'}`)
}
