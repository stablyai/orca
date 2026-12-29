/* oxlint-disable eslint/curly, eslint/no-unused-vars, eslint/max-lines -- throwaway lab script, never merged */
/* lab/repair/RULE.md: BUILD base|head, MODE node|bun, CASES regexp */
import fs from 'node:fs'
import readline from 'node:readline'
import { spawn } from 'node:child_process'
import { OUT, UD, HOME, VERSION, MODE, log, step, start, quit, app, api, until, must, sleep, hx, hostUp, sshWorks, hostState, slots, policy, serveRelease, SWITCH, drop, results } from './lib.mjs'
import * as ui from './ui.mjs'
const F = { fatal: true }, HEAD = process.env.BUILD === 'head', CASES = new RegExp(process.env.CASES), BUN = MODE === 'bun', FILE = 'bin/orca-provider-exec', TEXT = /incomplete or altered/
const root = (c, o = {}) => hx('h1', c, { user: 'root', ...o })
const release = await serveRelease(); hostUp('h1'); await until('ssh', () => sshWorks('h1'), 60000)
root('mkdir -p /home/tester/.orca-remote && mount -t tmpfs -o size=4g,mode=700 lab /home/tester/.orca-remote && chown tester:tester /home/tester/.orca-remote')
policy(BUN ? { [SWITCH]: { killSwitch: false, rolloutPercent: 0 } } : {})
fs.writeFileSync(`${UD}/orca-data.json`, JSON.stringify({ settings: { uiLanguage: 'en', defaultTuiAgent: 'blank', terminalGpuAcceleration: 'off', sidebarSectionsIntro: 'dismissed', experimentalBunAotRuntime: BUN, telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false } }, onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 }, ui: { contextualToursAutoEligible: false, contextualToursSeenIds: ['workspace-board', 'browser', 'browser-extensions', 'tasks', 'automations', 'workspace-creation'], browserImportHintHidden: true, worktreeCardsIntroNoticeSeen: true }, repos: [] }))
const slotOf = (s) => { const x = s.procs.find((q) => q.pid === s.serverPid); return /\.orca-remote\/(orcad-[^/ ]+)/.exec(`${x?.exe} ${x?.cmd}`)?.[1] }
const state = () => { const s = hostState('h1'); return { server: s.server, pid: s.serverPid, daemonPid: s.daemonPid, slot: slotOf(s), servers: s.procs.filter((q) => / --bind /.test(`${q.cmd} `) && !/\/(ba|da)?sh$/.test(q.exe)).length } }
const alive = (list) => list.filter((x) => root(`readlink /proc/${x.pid}/exe; cut -d' ' -f22 /proc/${x.pid}/stat`, { ok: false }) === x.id).length
const appLogs = (dir) => fs.readdirSync(dir).filter((f) => /^app-\d+\.log$/.test(f)).map((f) => fs.readFileSync(`${dir}/${f}`, 'utf8')).join('\n')
const installs = () => (appLogs(OUT) + (fs.existsSync(`${OUT}/other`) ? appLogs(`${OUT}/other`) : '')).split('installing them again').length - 1
const S = () => `~/.orca-remote/${slot}`
const sha = () => hx('h1', `sha256sum ${S()}/${FILE} | cut -c1-64`, { ok: false })
const all = () => hx('h1', `cd ${S()} && find . -type f ! -name '.orcad-*' ! -name '*.log*' -printf '%p %i %s\\n' | sort | sha256sum; cd ${S()} && find . -type f ! -name '.orcad-*' ! -name '*.log*' -print0 | sort -z | xargs -0 sha256sum | sha256sum`)
let shells = [], slot, good
const kept = (n) => { n.shells = `${alive(shells)} of 4`; must(alive(shells) === 4, 'a shell was lost') }
const command = async (n) => { await ui.openWorkspace('main'); await ui.tabs().first().click(); await sleep(1500); await app.page.keyboard.press('Control+c'); await sleep(700); n.typed = await ui.run('h1', 'true', 60000); must(+n.typed.split(':')[0] === shells[0].pid, 'another shell') }
const stop = async () => { await ui.leave('h1'); const s = state(); if (s.pid) { hx('h1', `kill -TERM ${s.pid}`); await until('the server ends', () => !state().pid, 30000) } }
const damage = (how) => hx('h1', how === 'missing' ? `rm ${S()}/${FILE}` : `python3 -c "
import sys
p=sys.argv[1]; h=open(p,'r+b'); h.seek(5000); b=h.read(1); h.seek(5000); h.write(bytes([b[0]^1])); h.close()" ${S()}/${FILE}`)
const heal = () => hx('h1', `[ "$(sha256sum ${S()}/${FILE} 2>/dev/null | cut -c1-64)" = ${good} ] || cp -p ~/keep ${S()}/${FILE}`)
const serves = (n, r) => { const s = state(); Object.assign(n, { state: s }); must(r.ok, `does not serve: ${r.text}`); must(s.servers === 1, `${s.servers} servers`); must(s.server === MODE && s.slot === slot, `serves ${s.server} from ${s.slot}`); must(sha() === good, 'the file is not back') }
await step('app starts, first connect, 4 terminals', async (n) => {
  await start(); await sleep(4000); await ui.clear(); n.version = await api('window.api.updater?.getVersion?.() ?? null'); must(n.version === VERSION, n.version); await ui.addHost('h1'); n.connectMs = await ui.connect('h1')
  await ui.addProject('h1', '/home/tester/demo', 'git'); await ui.clear(); await ui.openWorkspace('main'); if (!(await ui.term().isVisible().catch(() => false))) await ui.newTerminal()
  while ((await ui.tabs().count()) < 4) await ui.newTerminal()
  for (let i = 0; i < 4; i++) { await ui.tabs().nth(i).click(); await sleep(1200); const pid = +(await ui.run('h1', 'true', 60000)).split(':')[0]; shells.push({ pid, id: root(`readlink /proc/${pid}/exe; cut -d' ' -f22 /proc/${pid}/stat`) }) }
  must(new Set(shells.map((x) => x.pid)).size === 4, 'not 4 shells')
  if (BUN) { await until('the Bun slot', () => / bun/.test(slots('h1')), 420000, 2000); await sleep(10000); await ui.disconnect('h1'); await ui.connect('h1'); await sleep(5000) }
  const s = state(); n.state = s; must(s.server === MODE && s.slot, `${s.server} ${s.slot}`); slot = s.slot; good = sha(); must(good.length === 64, 'no file'); hx('h1', `cp -p ${S()}/${FILE} ~/keep`); n.disk = hx('h1', 'df -m ~/.orca-remote | tail -1; ls -A ~/.orca-remote'); kept(n)
}, F)
for (const how of ['missing', 'altered']) if (CASES.test(how)) await step(`${how} file, 3 connects`, async (n) => {
  await stop(); damage(how); const i0 = installs(); n.tries = []
  for (let i = 0; i < 3; i++) { const r = await ui.attempt('h1'); r.installs = installs() - i0; const s = state(); r.server = s.server; r.servers = s.servers; n.tries.push(r); log('try', r); if (HEAD) { serves(n, r); must(r.installs === 1, `${r.installs} installs`) } await sleep(5000); await stop() }
  n.says = [...new Set(appLogs(OUT).match(/[^\n]*(?:incomplete or altered|invalid readiness identity)[^\n]*/g) ?? [])].map((x) => x.slice(0, 300)).slice(-3); kept(n)
  if (!HEAD) { must(!n.tries[0].ok, 'base repaired it'); if (!BUN) must(n.tries.every((r) => !r.ok), 'base repaired it later'); heal(); const r = await ui.attempt('h1'); n.byHand = { ok: r.ok, server: state().server } } else { const r = await ui.attempt('h1'); serves(n, r) }
  kept(n); await command(n)
})
if (CASES.test('running')) await step('file deleted under a running server', async (n) => {
  const a = state(); must(a.pid, 'no server'); const i0 = installs(); damage('missing'); await ui.leave('h1'); n.try = await ui.attempt('h1'); const b = state(); n.a = a; n.b = b; must(n.try.ok && a.pid === b.pid && b.servers === 1, 'the running server was replaced'); must(installs() === i0, 'installed under a running server'); must(!sha(), 'the file came back'); kept(n); heal(); await command(n)
})
if (CASES.test('two') || CASES.test('join')) {
  const oHome = `${HOME}-other`, oOut = `${OUT}/other`; fs.mkdirSync(`${oHome}/run`, { recursive: true, mode: 0o700 }); fs.mkdirSync(`${oHome}/.config/orca`, { recursive: true }); fs.mkdirSync(oOut, { recursive: true })
  for (const k of ['key', 'key.pub']) fs.copyFileSync(`${HOME}/${k}`, `${oHome}/${k}`); fs.chmodSync(`${oHome}/key`, 0o600)
  const o = spawn('node', ['other.mjs'], { env: { ...process.env, LABHOME: oHome, OUT: oOut, OTHER_BUN: BUN ? '1' : '0' }, stdio: ['pipe', 'pipe', 'inherit'] }), waiting = new Map(); let seq = 0
  readline.createInterface({ input: o.stdout }).on('line', (l) => { if (l.startsWith('@@')) { const r = JSON.parse(l.slice(2)); waiting.get(r.id)?.(r) } else fs.appendFileSync(`${oOut}/other.log`, `${l}\n`) })
  const other = async (cmd, arg) => { const r = await new Promise((ok) => { const id = ++seq; waiting.set(id, ok); o.stdin.write(`${JSON.stringify({ id, cmd, arg })}\n`) }); must(!('error' in r), `second app, ${cmd}: ${r.error}`); return r.value }
  if (CASES.test('join')) await step('a new desktop alone, 3 connects to a damaged host', async (n) => {
    await until('its driver', () => fs.existsSync(`${oOut}/up`), 30000); await other('start'); await other('add'); await stop(); damage('altered'); const i0 = installs(); n.tries = []
    for (let i = 0; i < 3; i++) { const r = await other('attempt'); r.server = state().server; r.servers = state().servers; r.installs = installs() - i0; n.tries.push(r); log('try', r); if (r.ok) break; await sleep(3000); await other('leave') }
    must(n.tries.at(-1).ok, 'the new desktop never gets a server'); must(state().servers === 1, 'not one server'); kept(n)
    const m = await ui.attempt('h1'); n.first = m; n.after = state(); must(m.ok && n.after.servers === 1, 'the first desktop has no server'); kept(n); await command(n)
  })
  if (CASES.test('two')) await step('second desktop joins', async (n) => { await until('its driver', () => fs.existsSync(`${oOut}/up`), 30000); n.version = await other('start'); await other('add'); await stop(); damage('altered'); const i0 = installs(); n.try = await other('attempt'); n.installs = installs() - i0; must(n.try.ok, 'no connect'); const s = state(); must(sha() === good, 'the file is not back'); kept(n); must(s.server === MODE && s.slot === slot && s.servers === 1, `${s.server} ${s.slot}`) })
  if (CASES.test('two')) for (const gap of [0, 0, 4000]) await step(`both desktops connect, ${gap} ms apart`, async (n) => {
    await other('leave'); await stop(); damage('missing'); const i0 = installs(); let top = 0; const watch = setInterval(() => { top = Math.max(top, state().servers) }, 2000)
    const [x, y] = await Promise.all([ui.attempt('h1'), sleep(gap).then(() => other('attempt'))]); n.first = x; n.second = y
    if (!x.ok) { await sleep(3000); await ui.leave('h1'); n.firstAgain = await ui.attempt('h1') } if (!y.ok) { await sleep(3000); await other('leave'); n.secondAgain = await other('attempt') }
    clearInterval(watch); n.mostServers = top; n.installs = installs() - i0; serves(n, n.firstAgain ?? x); must((n.secondAgain ?? y).ok, 'the second desktop has no answer'); must(top <= 1, `${top} servers at once`); must(n.installs === 1, `${n.installs} installs`); kept(n); await command(n)
  })
  await other('quit', 'last').catch(() => {}); o.kill()
}
if (CASES.test('nofull')) await step('Bun, disk full: Node takes over', async (n) => {
  await stop(); damage('missing'); const before = all(), i0 = installs(); hx('h1', `cd ~/.orca-remote; free=$(df -k . | tail -1 | awk '{print $4}'); head -c $(( (free - 3072) * 1024 )) /dev/zero > ~/.orca-remote/filler`)
  n.try = await ui.attempt('h1'); n.state = state(); n.installs = installs() - i0; must(n.try.ok && n.state.server === 'node' && n.state.servers === 1, 'Node does not serve'); must(n.installs <= 1, 'more than one install'); must(all() === before, 'the Bun slot changed'); hx('h1', 'rm ~/.orca-remote/filler'); kept(n); await command(n)
})
else if (CASES.test('full')) await step('disk full, then space again', async (n) => {
  await stop(); damage('missing'); const before = all(); hx('h1', `cd ~/.orca-remote; free=$(df -k . | tail -1 | awk '{print $4}'); head -c $(( (free - 3072) * 1024 )) /dev/zero > ~/.orca-remote/filler`); n.df = hx('h1', 'df -k ~/.orca-remote | tail -1'); const i0 = installs(), log0 = appLogs(OUT).length
  n.try = await ui.attempt('h1'); await sleep(60000); n.installs = installs() - i0; n.says = appLogs(OUT).slice(log0).split('\n').filter((l) => /orcad\]|altered|space/i.test(l)).map((l) => l.slice(0, 300)).slice(-8); n.left = hx('h1', 'ls -A ~/.orca-remote'); n.state = state()
  hx('h1', 'rm ~/.orca-remote/filler'); must(!n.try.ok, 'served with a full disk'); must(all() === before, 'the slot changed'); must(n.installs <= 1, `${n.installs} installs`); must(TEXT.test(n.says.join() + n.try.text + n.try.seen), 'another error'); kept(n)
  await ui.leave('h1'); n.again = await ui.attempt('h1'); serves(n, n.again); kept(n); await command(n)
})
if (CASES.test('cut')) await step('network away in the middle of the install', async (n) => {
  await stop(); damage('missing'); const i0 = installs(); const t = Date.now(), run = ui.attempt('h1', 180000); await until('the install', () => installs() > i0, 120000, 20); n.startMs = Date.now() - t; await sleep(1500); n.during = hx('h1', 'ls -A ~/.orca-remote'); n.fileDuring = sha() === good; drop('h1', true); await sleep(60000); drop('h1', false); n.try = await run; n.tries = []
  let r = n.try; for (let i = 0; i < 5 && !(r.ok && state().servers === 1); i++) { await sleep(60000); await ui.leave('h1'); r = await ui.attempt('h1'); n.tries.push(r); log('after the cut', r) }
  n.left = hx('h1', 'ls -A ~/.orca-remote'); n.installs = installs() - i0; serves(n, r); kept(n); await command(n)
})
if (CASES.test('list')) await step('which damage gives this error', async (n) => { const r = spawn('docker', ['exec', '-i', '-u', 'tester', 'h1', 'bash', '-s', slot], { stdio: [fs.openSync('scan.sh', 'r'), fs.openSync(`${OUT}/list.txt`, 'w'), 'inherit'] }); await new Promise((ok) => r.on('exit', ok)); const l = fs.readFileSync(`${OUT}/list.txt`, 'utf8').split('\n').filter(Boolean); n.count = { all: l.length, incomplete: l.filter((x) => /INCOMPLETE$/.test(x)).length, changed: l.filter((x) => /CHANGED$/.test(x)).length, other: l.filter((x) => / other: /.test(x)), starts: l.filter((x) => / starts$/.test(x)) } })
hx('h1', 'cd ~/.orca-remote && tar -czf ~/logs.tgz $(find . -maxdepth 3 \\( -name "*.log*" -o -name "*.json" \\) -size -5000k)', { ok: false })
await quit().catch(() => {}); release.close(); process.exit(results.every((r) => r.ok) ? 0 : 1)
