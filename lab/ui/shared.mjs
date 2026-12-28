/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines -- throwaway lab script, never merged */
/* lab/rel325/RULE.md part S: an older app (OTHER=1.4.324|1.4.325) stays open while this newer app moves the shared host to Bun */
import fs from 'node:fs'
import os from 'node:os'
import readline from 'node:readline'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { OUT, UD, HOME, VERSION, log, step, start, quit, app, api, rpc, until, must, sleep, hx, hostUp, sshWorks, hostState, slots, policy, serveRelease, SWITCH, drop, results } from './lib.mjs'
import * as ui from './ui.mjs'
const F = { fatal: true }, OTHER = process.env.OTHER, p = () => app.page
const oHome = `${HOME}-other`, oOut = `${OUT}/other`
fs.mkdirSync(`${oHome}/run`, { recursive: true, mode: 0o700 }); fs.mkdirSync(`${oHome}/.config/orca`, { recursive: true }); fs.mkdirSync(oOut, { recursive: true })
for (const k of ['key', 'key.pub']) fs.copyFileSync(`${HOME}/${k}`, `${oHome}/${k}`)
fs.chmodSync(`${oHome}/key`, 0o600)
const release = await serveRelease(); hostUp('h1'); await until('ssh', () => sshWorks('h1'), 60000)
const o = spawn('node', ['other.mjs'], { env: { ...process.env, LABHOME: oHome, OUT: oOut, OLDAPP: `/pkg/${OTHER}/orca-ide`, MODE: 'node' }, stdio: ['pipe', 'pipe', 'inherit'] })
const waiting = new Map(); let seq = 0
readline.createInterface({ input: o.stdout }).on('line', (l) => { if (l.startsWith('@@')) { const r = JSON.parse(l.slice(2)); waiting.get(r.id)?.(r) } else fs.appendFileSync(`${oOut}/other.log`, `${l}\n`) })
const soft = (cmd, arg) => new Promise((ok) => { const id = ++seq; waiting.set(id, ok); o.stdin.write(`${JSON.stringify({ id, cmd, arg })}\n`) })
const older = async (cmd, arg) => { const r = await soft(cmd, arg); must(!('error' in r), `older app, ${cmd}: ${r.error}`); return r.value }
policy({ [SWITCH]: { killSwitch: false, rolloutPercent: 0 } })
fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify({ settings: { uiLanguage: 'en', defaultTuiAgent: 'blank', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', nativeChatProviders: { claude: true }, agentDefaultSurface: 'chat', experimentalBunAotRuntime: true, telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false } }, onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 }, ui: { contextualToursAutoEligible: false, contextualToursSeenIds: ['workspace-board', 'browser', 'browser-extensions', 'tasks', 'automations', 'workspace-creation'], browserImportHintHidden: true, worktreeCardsIntroNoticeSeen: true }, repos: [] }))
const state = () => { const s = hostState('h1'); return { server: s.server, pid: s.serverPid, daemonPid: s.daemonPid } }
const alive = (list) => list.filter((x) => hx('h1', `readlink /proc/${x.pid}/exe; cut -d' ' -f22 /proc/${x.pid}/stat`, { ok: false, user: 'root' }) === x.id).length
const record = () => { try { return JSON.parse(hx('h1', 'cat ~/.orca-remote/orcad-runtime-fallback.json', { ok: false })).failed ?? null } catch { return null } }
const answers = () => rpc(ui.id('h1'), 'status.get', {}, 8000).then(() => true, (e) => String(e.message).slice(0, 160))
const chat = () => p().locator('[data-native-chat-root="true"]:visible').first()
const say = async (t) => { await chat().locator('[data-native-chat-prompt-editor="true"]').first().click(); await p().keyboard.type(t); await chat().getByRole('button', { name: 'Send', exact: true }).click() }
const count = () => { const [pid, n] = hx('h1', 'tail -n 1 ~/stub.jsonl.count', { ok: false }).split(' '); return { pid: +pid, n: +n } }
const T = Date.now(); let shells = [], pid0
// Read from the runner: a look inside would use the slowed host's own CPU.
let seen = []; const outside = () => (spawnSync('docker', ['top', 'h1', '-eo', 'pid,args'], { encoding: 'utf8' }).stdout ?? '').split('\n').filter((l) => / --bind /.test(`${l} `) && /orca-remote/.test(l)).map((l) => `${/\/orcad --/.test(l) ? 'bun' : 'node'} ${l.trim().split(/\s+/)[0]}`).join(' + ') || 'none'
const sampler = setInterval(() => { const k = outside(); if (seen.at(-1)?.k !== k) { seen.push({ at: Math.round((Date.now() - T) / 1000), k }); log('host server', k) } }, 5000)
/** what the rule asks after each event; the healthy server must still be the one we started with */
const look = async (n) => { Object.assign(n, state()); n.same = n.pid === pid0; n.shells = `${alive(shells)} of ${shells.length}`; n.failed = record(); n.newer = await answers(); n.older = (await soft('answers')).value; n.servers = seen; seen = seen.slice(-1) }
const verdict = (n) => { must(n.same && n.server === 'bun', `THE HEALTHY SERVER WAS REPLACED: ${n.server} ${n.pid}, was ${pid0}`); must(alive(shells) === 4, 'a shell was lost'); must(!n.failed, 'Bun is marked as failed'); must(n.newer === true, 'the newer app has no answer') }
const event = (name, f) => step(name, async (n) => { const before = pid0; try { await f(n) } finally { await look(n); if (n.pid !== before) { n.stopped = true; pid0 = n.pid } } n.stopped ? must(false, `THE HEALTHY SERVER WAS REPLACED: now ${n.server}`) : verdict(n) })
await step('the older app uses the host first', async (n) => { await until('the older driver', () => fs.existsSync(`${oOut}/up`), 30000); n.version = await older('start'); must(n.version === OTHER, n.version); await older('add'); n.connectMs = await older('connect', 240000); await older('project'); Object.assign(n, state()); must(n.server === 'node', n.server) }, F)
await step('the newer app moves the host to Bun, 4 terminals and a chat', async (n) => {
  await start(); await sleep(4000); await ui.clear(); n.version = await api('window.api.updater?.getVersion?.() ?? null'); must(n.version === VERSION, n.version)
  // A host keeps its old server while any terminal lives, and the older app opens one by itself.
  hx('h1', 'pkill -HUP -f "[s]hell-ready/bash/rcfile"; sleep 2; pkill -KILL -f "[s]hell-ready/bash/rcfile"; true', { ok: false })
  await ui.addHost('h1'); n.connectMs = await ui.connect('h1')
  await until('this build active on the host', () => hx('h1', 'cat ~/.orca-remote/orcad-active.json').includes(`"activeAppVersion": "${VERSION}"`), 180000, 1000); await sleep(5000); n.first = state(); n.olderAfterUpdate = (await soft('answers')).value; n.olderCard = (await soft('card')).value
  if (!JSON.stringify(await rpc(ui.id('h1'), 'repo.list')).includes('/home/tester/demo')) await ui.addProject('h1', '/home/tester/demo', 'git')
  await until('the row', () => ui.row('main').isVisible(), 60000); await ui.openWorkspace('main'); if (!(await ui.term().isVisible().catch(() => false))) await ui.newTerminal()
  while ((await ui.tabs().count()) < 4) await ui.newTerminal()
  for (let i = 0; i < 4; i++) { await ui.tabs().nth(i).click(); await sleep(1200); const pid = +(await ui.run('h1', 'true', 60000)).split(':')[0]; shells.push({ pid, id: hx('h1', `readlink /proc/${pid}/exe; cut -d' ' -f22 /proc/${pid}/stat`, { user: 'root' }) }) }
  must(new Set(shells.map((x) => x.pid)).size === 4, 'not 4 shells')
  await until('the Bun slot', () => / bun/.test(slots('h1')), 420000, 2000); await sleep(10000)
  await ui.disconnect('h1'); n.again = await ui.connect('h1'); await sleep(5000); Object.assign(n, state()); n.slots = slots('h1'); must(n.server === 'bun', n.server); pid0 = n.pid; must(alive(shells) === 4, 'a shell was lost')
  const use = p().getByRole('button', { name: 'Use Chat UI' }); if (await use.isVisible().catch(() => false)) await use.click(); await until('Chat UI on', async () => (await api('window.api.settings.get()')).agentDefaultSurface === 'chat', 10000)
  await ui.openWorkspace('main'); await p().getByRole('button', { name: 'New tab', exact: true }).locator('visible=true').first().click(); await p().getByRole('menuitem', { name: /^Claude(?:\s|$)/i }).first().click(); await chat().waitFor({ timeout: 60000 }); await say('hello there'); await chat().getByText('Stub reply.').first().waitFor({ timeout: 60000 })
}, F)
await event('both apps open for 5 minutes', async (n) => { n.olderCard = (await soft('card')).value; await sleep(300000); n.olderCardLater = (await soft('card')).value })
if (results.at(-1).notes.older !== true) await event('the older app connects again after the move', async (n) => { await soft('disconnect'); const r = await soft('connect', 120000); n.connect = r.value ?? r.error; await sleep(20000) })
await event('10 reconnects of the older app during an agent turn', async (n) => {
  await say('count-long'); await sleep(3000); const a = count(); n.connects = []
  for (let i = 0; i < 10; i++) { await soft('disconnect'); const r = await soft('connect', 120000); n.connects.push(r.value ?? r.error); await sleep(8000) }
  await until('the end of the turn', async () => (await chat().getAttribute('data-native-chat-working')) !== 'true', 600000, 3000); const b = count(); n.turn = { a, b }; must(b.pid === a.pid && b.n >= 2690, `the agent turn was cut off at ${b.n} of 2699`)
})
for (const i of [1, 2]) await event(`network away for 60 s, ${i}`, async (n) => { drop('h1', true); await sleep(60000); drop('h1', false); await sleep(150000) })
await event('3 restarts of the older app', async (n) => { n.connects = []; for (let i = 0; i < 3; i++) { await soft('quit'); await soft('start'); await sleep(15000); const r = await soft('answers'); if (r.value !== true) { const c = await soft('connect', 120000); n.connects.push(c.value ?? c.error) } else n.connects.push('by itself'); await sleep(20000) } })
await event('host at 15 % of one core for 4 minutes, older app reconnects', async (n) => {
  execFileSync('docker', ['update', '--cpus', '0.15', 'h1']); try { n.connects = []; const end = Date.now() + 240000; while (Date.now() < end) { await soft('disconnect'); const r = await soft('connect', 90000); n.connects.push(r.value ?? r.error); await sleep(10000) } } finally { execFileSync('docker', ['update', '--cpus', String(os.cpus().length), 'h1']) } await sleep(150000)
})
const PORT = `sed -n 's/.*"boundEndpoint":"[^"]*:\\([0-9]*\\)".*/\\1/p' $(dirname "$(readlink /proc/PID/exe)")/.orcad-readiness | tail -n 1`
const portOf = (pid) => hx('h1', PORT.replace('PID', String(pid)), { ok: false })
await step('forced, prepare: the server takes another port than the older app remembers', async (n) => {
  n.port0 = portOf(pid0); must(n.port0, 'no port'); await soft('disconnect'); await ui.disconnect('h1')
  hx('h1', `kill -TERM ${pid0}; (setsid python3 -c "import socket,time
e=time.time()+30
while time.time()<e:
  try:
    s=socket.socket(); s.setsockopt(1,2,1); s.bind(('127.0.0.1',${n.port0})); s.listen(9); time.sleep(90); break
  except OSError: time.sleep(.1)" >/dev/null 2>&1 &)`)
  await sleep(6000); await ui.connect('h1'); await sleep(3000); Object.assign(n, state()); must(n.server === 'bun', n.server); n.port = portOf(n.pid); must(n.port && n.port !== n.port0, `still port ${n.port}`); pid0 = n.pid; must(alive(shells) === 4, 'a shell was lost'); await sleep(200000)
})
if (results.at(-1).ok) await event('forced: the port cannot be read while the older app connects, agent turn running', async (n) => {
  await ui.openWorkspace('main'); await ui.tabs().last().click(); await chat().waitFor({ timeout: 30000 }); await say('count-long again'); await sleep(3000); const a = count()
  const hide = 'for f in ~/.orca-remote/orcad-*/.orcad-readiness $(find ~ -maxdepth 4 -name orca-runtime.json 2>/dev/null)', slot = `$(dirname "$(readlink /proc/${pid0}/exe)")`
  n.hid = hx('h1', `${hide}; do [ -f "$f" ] && mv "$f" "$f.lab" && echo "$f"; done; true`)
  const r = await Promise.race([soft('connect', 60000), sleep(60000).then(() => ({ value: 'not in 60 s' }))]); n.connect = r.value ?? r.error
  hx('h1', 'for f in $(find ~ -maxdepth 4 \\( -name ".orcad-readiness.lab" -o -name "orca-runtime.json.lab" \\) 2>/dev/null); do [ -f "${f%.lab}" ] || mv "$f" "${f%.lab}"; done')
  const t = Date.now(); while (Date.now() - t < 480000) { if (state().pid !== pid0 && !n.stoppedAfterMs) n.stoppedAfterMs = Date.now() - t; await sleep(5000) }
  await sleep(70000); const b = count(); n.turn = { a, b, finished: b.pid === a.pid && b.n >= 2690 }; n.olderCard = (await soft('card')).value; n.chat = (await chat().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(-200)
})
await step('afterwards: the newer app goes on', async (n) => { n.newer = await answers(); if (n.newer !== true) { await ui.disconnect('h1').catch(() => {}); n.connect = await ui.connect('h1') } await look(n); await ui.openWorkspace('main'); await ui.tabs().first().click(); await sleep(1500); n.shell = await ui.run('h1', 'true', 60000) })
clearInterval(sampler); fs.writeFileSync(`${OUT}/host.txt`, `${hx('h1', 'cat ~/.orca-remote/orcad-runtime-fallback.json', { ok: false })}\n${slots('h1')}`)
await Promise.race([soft('quit', 'last'), sleep(60000)]); o.kill(); await quit().catch(() => {}); release.close(); process.exit(results.every((r) => r.ok) ? 0 : 1)
