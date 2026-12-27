// SCRATCH, CI only: drives the published Orca.app itself, hidden, with its own CLI and renderer calls. app.mjs <fresh|update|updater|downloads>
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, cpSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'
if (process.platform !== 'darwin' || process.env.GITHUB_ACTIONS !== 'true') throw new Error('CI only')
const LAB = process.env.LAB, { arch } = process, HOME = homedir(), UD = join(HOME, 'Library/Application Support/orca'), APP = '/Applications/Orca.app'
const EXE = join(APP, 'Contents/MacOS/Orca'), JOB = 'orca-lab-app', DOMAIN = `gui/${process.getuid()}`, out = join(LAB, 'results.txt'), WORK = join(HOME, 'lab-project')
const POLICY = join(UD, 'bun-aot-staged-helpers-policy-stable.json'), asset = `orca-daemon-runtime-darwin-${arch}.zst`
const say = (...a) => { const l = `${new Date().toISOString().slice(11, 19)} ${a.join(' ')}`; console.log(l); appendFileSync(out, l + '\n') }
let bad = 0
const verdict = (ok, name, d = '') => { if (!ok) bad++; say(`${ok ? 'PASS' : 'FAIL'} ${name}${d === '' ? '' : ` | ${String(d).replaceAll('\n', ' / ').slice(0, 700)}`}`); return ok }
const sh = (c) => spawnSync('/bin/bash', ['-c', c], { encoding: 'utf8', maxBuffer: 1 << 28 }).stdout.trim()
const until = async (f, ms, step = 500) => { const t = Date.now(); for (;;) { const v = await f(); if (v || Date.now() - t > ms) return v; await delay(step) } }
const exact = (pid) => { if (!Number.isInteger(pid) || pid < 100) throw new Error(`not a process number: ${pid}`); return pid }
const alive = (pid) => { try { process.kill(exact(pid), 0); return true } catch { return false } }
const plain = { HOME, USER: process.env.USER, LOGNAME: process.env.USER, SHELL: '/bin/zsh', LANG: 'en_US.UTF-8', PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TMPDIR: process.env.TMPDIR, ORCA_BACKGROUND_LAUNCH: '1', ORCA_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1' }
function install(v) { rmSync(APP, { recursive: true, force: true }); execFileSync('/usr/bin/ditto', ['-x', '-k', join(LAB, 'dl', v, `Orca-${v}${arch === 'arm64' ? '-arm64' : ''}-mac.zip`), '/Applications']); say(`installed ${sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`)}`) }
const policy = (revision, killSwitch) => { mkdirSync(UD, { recursive: true, mode: 0o700 }); writeFileSync(POLICY, JSON.stringify({ revision, helpers: { 'macos-daemon-v3': { killSwitch, rolloutPercent: 0 } } })) }
async function profile() {
  await stopEverything(); rmSync(UD, { recursive: true, force: true }); rmSync(join(HOME, '.orca'), { recursive: true, force: true }); mkdirSync(UD, { recursive: true, mode: 0o700 })
  const f = join(LAB, 'onboarding.mjs'); await build({ entryPoints: ['tests/e2e/desktop/electron-fixtures/e2e-completed-onboarding-profile.ts'], bundle: true, platform: 'node', format: 'esm', outfile: f, logLevel: 'error' })
  const p = (await import(f)).getE2ECompletedOnboardingProfile(); writeFileSync(join(UD, 'orca-data.json'), JSON.stringify({ ...p, settings: { telemetry: { ...p.settings.telemetry, optedIn: false }, experimentalBunAotRuntime: true } }))
  if (!existsSync(WORK)) { mkdirSync(WORK); sh(`cd ${WORK} && git init -q && git -c user.name=lab -c user.email=lab@example.invalid commit -q --allow-empty -m x`) }
}
/** Its own launchd job, so macOS does not treat it as part of the runner. */
async function open(extra = {}) {
  const job = join(LAB, 'app.plist'), log = join(LAB, 'app-log.txt'); appendFileSync(log, `\n######## open ${new Date().toISOString()} ${JSON.stringify(extra)}\n`)
  sh(`/bin/launchctl bootout ${DOMAIN}/${JOB} 2>/dev/null; sleep 1`)
  writeFileSync(job, JSON.stringify({ Label: JOB, ProgramArguments: [EXE, '--remote-debugging-port=9333', '--password-store=basic', '--use-mock-keychain', '-ApplePersistenceIgnoreState', 'YES'], EnvironmentVariables: { ...plain, ...extra }, RunAtLoad: true, AbandonProcessGroup: true, ProcessType: 'Interactive', StandardOutPath: log, StandardErrorPath: log }))
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', job]); const t = Date.now(); execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, job])
  const ready = await until(async () => { const r = cli(['worktree', 'list', '--json'], 20_000); return r?.ok }, 120_000, 1000)
  verdict(ready, `Orca ${sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`)} starts and answers its CLI`, `${Date.now() - t} ms`)
}
const appPid = () => Number(sh(`/bin/ps axww -o pid=,args= | awk '$2=="${EXE}" && !/--type=/ {print $1}' | head -1`)) || 0
async function quit() { const p = appPid(); if (!p) return; process.kill(exact(p), 'SIGTERM'); const gone = await until(() => !alive(p), 40_000); verdict(gone, 'the app quits', p); await delay(1500) }
function cli(args, timeout = 60_000) { const r = spawnSync(join(APP, 'Contents/Resources/bin/orca'), args, { encoding: 'utf8', timeout, env: { ...plain }, cwd: existsSync(WORK) ? WORK : HOME }); try { return JSON.parse(r.stdout) } catch { return { ok: false, raw: `${r.stdout}${r.stderr}`.slice(0, 500) } } }
async function page(code, ms = 120_000) {
  const list = await until(async () => (await fetch('http://127.0.0.1:9333/json').then((r) => r.json()).catch(() => [])).find((t) => t.type === 'page' && !/devtools/.test(t.url)), 60_000); if (!list) return { error: 'no page' }
  const ws = new WebSocket(list.webSocketDebuggerUrl); await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no })
  const answer = await new Promise((ok) => { const t = setTimeout(() => ok({ error: 'no answer' }), ms); ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(t); ok(m.result?.exceptionDetails ? { error: m.result.exceptionDetails.exception?.description ?? 'threw' } : { value: m.result?.result?.value }) } }; ws.onclose = () => ok({ error: 'closed' }); ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: `(async () => (${code}))()`, awaitPromise: true, returnByValue: true } })) })
  ws.close(); return answer
}
/** Every terminal daemon of this profile: number, runtime, whether launchd owns it. */
function daemons() {
  return sh(`/bin/ps axww -o pid=,ppid=,args=`).split('\n').filter((l) => /daemon-entry/.test(l) && l.includes('.sock') && !l.includes('daemon-relay-entry') && !/\/bin\/(ba)?sh|awk/.test(l)).map((l) => { const [pid, ppid] = l.trim().split(/\s+/).map(Number); return { pid, runtime: l.includes('--orca-internal-child') ? 'bun' : 'node', copy: l.includes('daemon-host/macos/'), launchd: ppid === 1 && sh(`/bin/launchctl list | awk '$1==${pid}{print $3}'`) } })
}
const only = async (what, ms = 90_000) => { let d; await until(() => (d = daemons()).length === 1 && (!what || d[0].runtime === what), ms, 1000); return d.length === 1 ? d[0] : { pid: 0, runtime: `${d.length} daemons ${JSON.stringify(d)}` } }
async function stopEverything() { const p = appPid(); if (p) { process.kill(p, 'SIGKILL'); await delay(1000) } sh(`/bin/launchctl bootout ${DOMAIN}/${JOB} 2>/dev/null`); for (const d of daemons()) { process.kill(exact(d.pid), 'SIGKILL') } for (const p of sh(`/usr/bin/pgrep -x orca-terminal-host`).split('\n').filter(Boolean)) process.kill(exact(Number(p)), 'SIGKILL'); await delay(1500) }
const ready = () => sh(`ls -d "${UD}"/daemon-host/macos/*/ready-for 2>/dev/null`).split('\n').filter(Boolean)
const file = (n) => join(LAB, 'shell', n), got = (n) => { try { return readFileSync(file(n), 'utf8').trim() } catch { return '' } }
mkdirSync(join(LAB, 'shell'), { recursive: true })
const terms = {}
async function type(name, text) { const r = cli(['terminal', 'send', '--terminal', terms[name].handle, '--text', text, '--enter', '--json']); if (!r.ok) say('send failed', name, JSON.stringify(r).slice(0, 300)); return r.ok }
async function term(name) {
  const r = await until(() => { const x = cli(['terminal', 'create', '--worktree', `path:${WORK}`, '--title', name, '--json']); return x.ok ? x : (say('create failed', JSON.stringify(x).slice(0, 300)), null) }, 60_000, 3000); if (!r) { verdict(false, `terminal ${name} opens`); return }
  terms[name] = { handle: r.result.terminal.handle }; rmSync(file(name), { force: true }); await delay(1500); await type(name, `echo $$ $PPID > ${file(name)}`)
  await until(() => got(name), 30_000); terms[name].pid = Number(got(name).split(' ')[0]) || 0; verdict(terms[name].pid > 0, `terminal ${name} opens and runs what is typed`, got(name))
}
/** After a reopen, a replaced app or a replaced daemon: the same shell, reached through the app again. */
async function same(why) {
  for (const [name, t] of Object.entries(terms)) {
    const f = `${name}-again`; rmSync(file(f), { force: true })
    const found = await until(async () => { const l = cli(['terminal', 'list', '--json']); const hit = (l.result?.terminals ?? []).find((x) => x.title === name || x.handle === t.handle || x.customTitle === name); if (hit) t.handle = hit.handle; await type(name, `echo $$ > ${file(f)}`); return until(() => got(f), 5000) }, 90_000, 2000)
    verdict(alive(t.pid) && Number(found) === t.pid, `${why}: terminal ${name} is the same shell and takes typing`, `was ${t.pid}, answers ${found || 'nothing'}, alive ${alive(t.pid)}`)
  }
}
async function heavy(name, tag) {
  rmSync(file('n'), { force: true }); const t = Date.now(); await type(name, `/usr/bin/seq 1 3000000; echo END-${tag}-$((40+2)) ; echo done > ${file('n')}`); const ok = await until(() => got('n'), 240_000)
  await delay(2000); const text = JSON.stringify(cli(['terminal', 'read', '--terminal', terms[name].handle, '--limit', '20', '--json']).result ?? {}); verdict(ok && text.includes('3000000') && text.includes(`END-${tag}-42`), `${tag}: 23 MB of output ends exactly`, `${Date.now() - t} ms`)
  rmSync(file('i'), { force: true }); await type(name, `/usr/bin/yes orca`); await delay(3000); cli(['terminal', 'send', '--terminal', terms[name].handle, '--text', '\x03', '--json']); await delay(1000); await type(name, `echo stopped > ${file('i')}`); verdict(await until(() => got('i'), 30_000), `${tag}: Ctrl-C stops endless output`)
}
async function identity(d, tag) {
  const cs = sh(`/usr/bin/codesign -dvvv +${d.pid} 2>&1`), copy = sh(`/bin/ps -ww -o command= -p ${d.pid}`)
  verdict(d.copy && /^com\.stablyai\.orca\.terminal\./.test(d.launchd), `${tag}: launchd runs the daemon from the profile's copy`, `${d.runtime} ${d.launchd}`); verdict(/Identifier=com\.stablyai\.orca\n/.test(cs + '\n') && /TeamIdentifier=(?!not set)/.test(cs), `${tag}: the live process is signed as Orca`, `${/TeamIdentifier=.*/.exec(cs)?.[0]} ${/CDHash=.*/.exec(cs)?.[0]}`)
  say(`${tag}: ${copy.slice(0, 260)}`); say(`${tag}: footprint ${sh(`sudo /usr/bin/footprint -p ${d.pid} 2>/dev/null | grep -m1 -i 'footprint:'`)}`)
}
const download = async () => { const t = Date.now(); const r = await until(() => ready()[0], 240_000, 1000); verdict(r, 'the app downloads and checks the published file by itself', `${Date.now() - t} ms after ready`); if (r) { say('ready-for:', readFileSync(r, 'utf8').replaceAll('\n', ' ')); verdict(!/quarantine/.test(sh(`/usr/bin/xattr -lr "${join(r, '..')}"`)), 'no quarantine mark') } return r }
const restart = async () => { const r = await page('window.api.pty.management.restart()'); let v = r.value; if (v?.reason === 'confirmation-required') v = (await page(`window.api.pty.management.restart(${JSON.stringify(v.adoptedNonce)})`)).value; say('restart terminals:', JSON.stringify(v ?? r)); return v?.success }
const forget = () => { for (const k of Object.keys(terms)) delete terms[k] }
async function fresh() {
  install('1.4.324'); await profile(); policy(1000, false); await open(); cli(['repo', 'add', '--path', WORK, '--json']); await term('a'); let d = await only('node'); verdict(d.runtime === 'node', 'before the download the daemon is Node', d.runtime); await identity(d, 'node')
  await heavy('a', 'node'); const n0 = d.pid; await download(); verdict((await only()).pid === n0, 'the download does not touch the running daemon'); await same('after the download')
  forget(); verdict(await restart(), 'Restart terminals works'); await term('b'); d = await only('bun'); verdict(d.runtime === 'bun', 'the next daemon is the Bun build', d.runtime); await identity(d, 'bun'); await term('c'); await heavy('b', 'bun')
  await quit(); await delay(20_000); verdict(alive(d.pid) && alive(terms.b.pid), 'daemon and shells outlive the app'); await open(); await same('after quit and reopen'); verdict((await only()).pid === d.pid, 'the same Bun daemon serves on')
  // kill -9
  const t = Date.now(); process.kill(exact(d.pid), 'SIGKILL'); say(`kill -9 ${d.pid}`); const next = await until(() => daemons().find((x) => x.pid !== d.pid), 90_000, 250); say(`next daemon after ${Date.now() - t} ms: ${JSON.stringify(next)}`)
  await same('after kill -9'); const after = await only(); verdict(after.pid && Date.now() - t < 120_000, 'one daemon serves after kill -9', JSON.stringify(after)); await term('d')
  say('marker files:', sh(`find "${UD}" -maxdepth 4 -iname '*disabled*' | head`) || 'none'); d = after
  // the switch goes off
  await quit(); policy(1001, true); await open(); await same('switch off'); verdict((await only()).pid === d.pid, 'switch off keeps the running daemon', d.runtime); forget(); await restart(); await term('e'); d = await only('node'); verdict(d.runtime === 'node', 'switch off: the next daemon is Node', d.runtime)
  // a Bun copy that breaks after its checks
  await quit(); policy(1002, false); await open(); await download(); await quit(); const copy = ready()[0] && join(ready()[0], '..')
  if (copy) { const exe = join(copy, 'app.noindex/Orca Agents.app/Contents/MacOS/Orca Agents'); writeFileSync(exe, '#!/bin/sh\ntrap "" TERM\nwhile :; do sleep 1; done\n'); chmodSync(exe, 0o755); const s = statSync(exe); const [v] = readFileSync(join(copy, 'ready-for'), 'utf8').split('\n'); writeFileSync(join(copy, 'ready-for'), `${v}\n${s.ino}-${s.size}-${s.mtimeMs}`)
    await open(); forget(); const r0 = Date.now(); await restart(); await term('f'); d = await only('node'); verdict(d.runtime === 'node' && Date.now() - r0 < 60_000, 'a Bun daemon that hangs: Node takes over', `${Date.now() - r0} ms incl. restart and terminal`); const mark = sh(`find "${UD}" -maxdepth 4 -iname '*disabled*' | head`); verdict(mark, 'the breaker is written', mark)
    await quit(); await open(); await same('after the breaker'); forget(); await restart(); await term('g'); verdict((await only('node')).runtime === 'node', 'after an app restart it stays Node') }
}
async function update() {
  install('1.4.323'); await profile(); await open(); cli(['repo', 'add', '--path', WORK, '--json']); await term('a'); await term('b'); const old = await only('node'); await identity(old, '1.4.323 node')
  await type('b', `for i in $(seq 1 100000); do echo $i > ${file('tick')}; sleep 1; done`); await delay(3000); const b = terms.b; delete terms.b
  await quit(); policy(1000, false); install('1.4.324'); await open(); await same('1.4.323 to 1.4.324'); const d = await only(); say('daemon after the update:', JSON.stringify(d)); const n = Number(got('tick')); await delay(4000); verdict(alive(b.pid) && Number(got('tick')) > n, 'a running loop goes on through the update', `${n} then ${got('tick')}`)
  await download(); await quit(); await open(); await same('second start of 1.4.324'); say('daemon at the second start:', JSON.stringify(await only())); verdict(alive(b.pid), 'the loop is still there')
}
/** The way people get it: 1.4.323 finds, downloads and installs 1.4.324 itself. */
async function updater() {
  install('1.4.323'); await profile(); policy(1000, false); await open(); cli(['repo', 'add', '--path', WORK, '--json']); await term('a'); const old = await only('node'); say('before:', JSON.stringify(old)); const status = async () => JSON.stringify((await page('window.api.updater.getStatus()')).value ?? {})
  await page('window.api.updater.check()'); let s = await until(async () => { const x = await status(); return /available|downloaded|error|not-available/.test(x) && !/checking/.test(x) && x }, 120_000, 2000); say('check:', s); if (!verdict(/1\.4\.\d+/.test(s ?? '') && !/error|not-available/.test(s ?? ''), 'the released app offers the update', s)) return
  const next = /1\.4\.(\d+)/.exec(s)[0]; const staged = await until(() => ready().find((r) => readFileSync(r, 'utf8').startsWith(next)), 180_000, 1000); verdict(staged, `the helper of ${next} is fetched before the update`)
  await page('window.api.updater.download()'); s = await until(async () => { const x = await status(); return /"downloaded"|error/.test(x) && x }, 600_000, 3000); say('download:', s); if (!verdict(/"downloaded"/.test(s ?? ''), 'the update is downloaded', s)) return
  const before = appPid(); say('install:', JSON.stringify(await page('window.api.updater.quitAndInstall()', 60_000))); const swapped = await until(() => sh(`/usr/bin/defaults read ${APP}/Contents/Info CFBundleShortVersionString`) === next, 300_000, 1000); verdict(swapped, `the app replaced itself with ${next}`); await until(() => !alive(before), 60_000); await delay(5000)
  if (!appPid()) say('it did not reopen by itself (started by a launchd job here)'); else { say(`it reopened as ${appPid()}`); await delay(10_000); process.kill(exact(appPid()), 'SIGTERM'); await delay(6000) }
  await open(); await same('real update'); const d = await only('bun'); verdict(d.runtime === 'bun', 'the first start after the update runs on Bun', JSON.stringify(d)); await identity(d, 'after the real update'); await heavy('a', 'updated')
}
async function downloads() {
  install('1.4.324'); const good = readFileSync(join(LAB, 'dl/1.4.324', asset)), sum = readFileSync(join(LAB, 'dl/1.4.324', `${asset}.sha256`)); let mode = 'missing', asked = 0
  const srv = createServer((q, r) => { asked++; if (mode === 'missing') { r.statusCode = 404; return void r.end() } if (q.url.endsWith('.sha256')) return void r.end(sum); if (mode === 'corrupt') { const b = Buffer.from(good); b[b.length >> 1] ^= 0xff; r.setHeader('content-length', b.length); return void r.end(b) } r.setHeader('content-length', good.length); r.write(good.subarray(0, good.length >> 1), () => setTimeout(() => r.destroy(), 200)) }); await new Promise((ok) => srv.listen(0, '127.0.0.1', ok))
  for (mode of ['missing', 'corrupt', 'cut off']) { asked = 0; forget(); await profile(); policy(1000, false); await open({ ORCA_DAEMON_JIT_RUNTIME_URL: `http://127.0.0.1:${srv.address().port}/${asset}` }); cli(['repo', 'add', '--path', WORK, '--json']); await term('a'); await until(() => asked > 0, 150_000, 1000); await delay(25_000)
    const left = sh(`ls "${UD}/daemon-host/macos" | grep -i staging`); verdict(asked > 0 && !ready().length && !left, `${mode} download: nothing installed, nothing left`, `${asked} requests ${left}`); await same(`${mode} download`); forget(); await restart(); await term('b'); verdict((await only('node')).runtime === 'node', `${mode} download: Node goes on serving`) }
  srv.closeAllConnections(); srv.close()
}
const part = process.argv[2]; say(`#### app ${part} on macOS ${sh('sw_vers -productVersion')} ${arch}`)
try { await { fresh, update, updater, downloads }[part]() } catch (e) { verdict(false, `${part} ended early`, e.stack) }
await stopEverything(); sh(`cp -R "${UD}/logs" "${LAB}/logs-${part}" 2>/dev/null`); say(`app ${part}: ${bad ? `${bad} FAILED` : 'all passed'}`); process.exit(bad ? 1 : 0)
