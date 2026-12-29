/* oxlint-disable eslint/curly, no-await-in-loop -- throwaway lab driver, never merged */
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { app, api, rpc, hx, hostState, slots, sleep, must, until, step, start, quit, OUT, UD } from './lib.mjs'
import { rowsOf } from './inside.mjs'
import * as ui from './ui.mjs'
const p = () => app.page
export const SHA = process.env.SERVER_SHA
export const root = (cmd, o = {}) => hx('h1', cmd, { user: 'root', ...o })
export const RECORD = '~/.orca-remote/orcad-runtime-fallback.json'
export const record = () => {
  const f = hx('h1', 'find ~/.orca-remote -maxdepth 4 -name orcad-runtime-fallback.json | head -1')
  return f ? { file: f, ...JSON.parse(hx('h1', `cat '${f}'`)) } : null
}
/** What the product keeps on purpose: a host that failed or was moved off this build stays on Node. The next case needs a clean start. */
export function clearRecord() {
  const r = record()
  if (!r) return
  const { file, left: _left, ...rest } = r
  spawnSync('docker', ['exec', '-i', '-u', 'tester', 'h1', 'bash', '-c', `cat > '${file}'`], { input: JSON.stringify({ ...rest, crashes: [], failed: null }) })
  hx('h1', `python3 - <<'EOF'
import json, os
f = os.path.expanduser('~/.orca-remote/orcad-active.json')
r = json.load(open(f))
if r.pop('rolledBackFrom', None):
    with open(f, 'r+') as o:
        o.write(json.dumps(r)); o.truncate()
EOF`)
}
export const bunSlot = () => hx('h1', 'ls -d ~/.orca-remote/orcad-*/orcad 2>/dev/null | head -1 | xargs -r dirname', { ok: false })
export const active = () => JSON.parse(hx('h1', 'cat ~/.orca-remote/orcad-active.json')).active
export const slotSha = () => hx('h1', `sha256sum < '${bunSlot()}/orcad' | cut -c1-64`, { ok: false })
export const localCopy = () => ['', '-arm64'].some((x) => fs.existsSync(`${UD}/bun-linux-server${x}/${process.env.VERSION}/server.json`))
export const answers = (ms = 5000) => rpc(ui.id('h1'), 'status.get', {}, ms).then(() => true, () => false)
export const hostBack = (ms = 180000) => until('the host answers', () => answers(), ms, 1000)
export const facts = () => {
  const s = hostState('h1')
  return { server: s.server, serverPid: s.serverPid, serverMb: s.serverMb, daemon: s.daemon, daemonPid: s.daemonPid, daemonMb: s.daemonMb, servers: s.servers, daemons: s.daemons }
}
export const processes = () =>
  hostState('h1').procs.map((x) => `${x.pid} ${x.exe.split('/').at(-1)} ${x.kb} ${x.cmd.replace('/home/tester/', '').slice(0, 130)}`)
/** The program that serves is the published one: read from the running process, not from its file name. */
export function runningIsPublished(n) {
  const { server, serverPid } = hostState('h1')
  if (server !== 'bun') return
  n.runningSha = root(`sha256sum < /proc/${serverPid}/exe | cut -c1-64`)
  must(n.runningSha === SHA, `the running server is ${n.runningSha}`)
}
export const slotReady = async (n) => {
  const t = Date.now()
  await until('the Bun slot beside the Node one', () => / bun/.test(slots('h1')) && localCopy(), 400000, 1000)
  n.readyMs = Date.now() - t
  await sleep(8000)
  n.slotSha = slotSha()
  must(n.slotSha === SHA, `the slot holds ${n.slotSha}`)
}
export const chat = () => p().locator('[data-native-chat-root="true"]:visible').first()
export const say = async (t) => {
  await chat().locator('[data-native-chat-prompt-editor="true"]').first().click()
  // A message that could not be sent stays in the box; it must not become part of this one.
  await p().keyboard.press('Control+a')
  await p().keyboard.press('Delete')
  await p().keyboard.type(t)
  await chat().getByRole('button', { name: 'Send', exact: true }).click()
}
export const journal = () =>
  JSON.parse(
    hx(
      'h1',
      `python3 - <<'EOF'
import glob, json, os, re, sqlite3
text = ''
for f in glob.glob(os.path.expanduser('~/.*/**/agent-session-domain.db'), recursive=True):
    text += ' '.join(str(r) for r in sqlite3.connect(f).execute('select payload_json from journal_items'))
seen = [int(x) for x in re.findall(r'Step (\\d+): checking', text)]
want = [i for i in range(1, 300) if i % 25]
print(json.dumps({'replies': text.count('Stub reply.'), 'said': sorted(set(re.findall(r'(?:note|count-up) [a-z0-9-]+', text))), 'missing': [i for i in want if i not in seen][:10], 'least': min(seen.count(i) for i in want), 'most': max(seen.count(i) for i in want)}))
EOF`
    )
  )
/** The user's things that must live through every change of the server. */
export const mine = { ids: {}, turns: 0, said: [], heard: 0 }
const activeId = () => ui.active().getAttribute('data-tab-id')
const rows = () => rowsOf(p())
export async function setUp(ctx) {
  mine.ctx = ctx
  await step('my terminals, an agent in a terminal, a chat', async (n) => {
    await ctx.row(ctx.G)
    const list = async () => ui.tabs().evaluateAll((e) => e.map((x) => x.getAttribute('data-tab-id')))
    const [a, counter] = await list()
    Object.assign(mine.ids, { a, counter })
    await ui.newTerminal()
    await ui.type('claude')
    n.agent = (await ui.see(/stub agent (\d+) ready/)).match(/stub agent (\d+) ready/)[1]
    mine.agent = n.agent
    mine.ids.agent = await activeId()
    await p().getByRole('button', { name: 'New tab', exact: true }).locator('visible=true').first().click()
    await p().getByRole('menuitem', { name: /^Claude(?:\s|$)/i }).first().click()
    await chat().waitFor({ timeout: 60000 })
    mine.ids.chat = await activeId()
    await say('note first')
    mine.said.push('note first')
    await chat().getByText('Stub reply.').first().waitFor({ timeout: 60000 })
    n.ids = mine.ids
    n.processes = processes()
  }, { fatal: true })
}
/** Opens one of my tabs; the id is kept over a restart of the app, else its content tells. */
async function open(kind) {
  const { row, G, term } = mine.ctx
  const is = {
    a: async () => (await ui.term().isVisible()) && (await ui.run('h1', 'true', 8000).catch(() => '')) === term.a,
    counter: async () => (await ui.term().isVisible()) && (await rows()).some((l) => /^tick-\d+$/.test(l)),
    agent: async () => (await ui.term().isVisible()) && (await rows()).some((l) => l.startsWith(`stub agent ${mine.agent} `)),
    chat: () => chat().isVisible()
  }[kind]
  await row(G)
  const byId = p().locator(`[data-testid="sortable-tab"][data-tab-id="${mine.ids[kind]}"]:visible`).first()
  if (await byId.isVisible().catch(() => false)) {
    await byId.click()
    if (await until(kind, is, 25000, 500).catch(() => false)) return
  }
  // Never types into the counter or the agent by mistake: those are recognised by reading.
  for (const other of kind === 'a' ? ['counter', 'agent', 'chat'] : []) if (!mine.ids[other]) throw new Error('tabs unknown')
  for (let i = 0; i < (await ui.tabs().count()); i++) {
    const t = ui.tabs().nth(i)
    const id = await t.getAttribute('data-tab-id')
    if (Object.entries(mine.ids).some(([k, v]) => k !== kind && v === id)) continue
    await t.click()
    await sleep(1500)
    if (await is().catch(() => false)) return void (mine.ids[kind] = id)
  }
  throw new Error(`my ${kind} is gone`)
}
/** The counter's lines that the terminal holds: each number once and in order, up to what the host has written by now. */
export async function counter(n) {
  await open('counter')
  await sleep(1500)
  const read = async () => {
    const wrote = +hx('h1', 'until t=$(cat /tmp/tick) && [ -n "$t" ]; do sleep 0.05; done; echo $t')
    await sleep(2500)
    const all = (await rows()).map((l) => l.trimEnd()).filter(Boolean)
    const ticks = all.map((l) => /^tick-(\d+)$/.exec(l)?.[1]).map((x) => (x ? +x : null))
    const from = ticks.findIndex((x) => x !== null)
    const holes = []
    for (let i = from + 1; i < ticks.length; i++) if (ticks[i] !== ticks[i - 1] + 1) holes.push([i, all.slice(Math.max(0, i - 2), i + 3)])
    return { wrote, first: ticks[from], last: ticks.at(-1), holes: holes.length, where: holes.slice(0, 5) }
  }
  n.counter = await read()
  if (n.counter.holes || !(n.counter.last >= n.counter.wrote)) {
    fs.writeFileSync(`${OUT}/counter-${Date.now()}.json`, JSON.stringify(await rows()))
    await sleep(5000)
    n.counterLater = await read()
  }
  must(n.counter.last >= n.counter.wrote, `the counter stands at ${n.counter.last} of ${n.counter.wrote}`)
  must(n.counter.holes === 0, `the counter has ${n.counter.holes} holes`)
}
/** Every number that the counter's terminal holds, with the places where one does not follow the one before (rule-lines.txt). */
export async function tickFaults() {
  await open('counter')
  await sleep(4000)
  const read = async () => {
    const t = (await rows()).map((l) => /^tick-(\d+)$/.exec(l.trimEnd())?.[1]).filter(Boolean).map(Number)
    const faults = []
    for (let i = 1; i < t.length; i++) if (t[i] !== t[i - 1] + 1) faults.push(`${t[i] <= t[i - 1] ? 'repeat' : 'gap'} ${t[i - 1]}>${t[i]}`)
    return { rows: t.length, first: t[0], last: t.at(-1), faults }
  }
  const one = await read()
  await sleep(10000)
  const two = await read()
  return { one, two, stays: one.faults.filter((x) => two.faults.includes(x)) }
}
export const showChat = () => open('chat')
/** Starts a long answer, so that the change comes in the middle of it. */
export async function longAnswer(label, n) {
  await open('chat')
  await say(`count-up ${label}`)
  mine.said.push(`count-up ${label}`)
  mine.turns++
  await until('a streaming answer', async () => /Step 9:/.test((await chat().innerText()).split(`count-up ${label}`)[1] ?? ''), 30000)
  n.during = true
}
/** Ends the chat's idle agent, as Orca does itself after a while; the next message starts it again. */
export const endChatAgent = () => hx('h1', 'pkill -f "[c]laude-stub.*input-format"', { ok: false })
export async function chatEnds() {
  await open('chat')
  await until('the long answer has ended', async () => (await chat().getAttribute('data-native-chat-working')) !== 'true', 150000, 1000)
}
/** After any change: the same shell and agent, no hole, the chat whole and usable, one server and one daemon. */
export async function allThere(label, n, { cut = false } = {}) {
  const wrong = []
  const part = async (name, f) => {
    try {
      await f()
    } catch (e) {
      wrong.push(`${name}: ${String(e.message).slice(0, 250)}`)
    }
  }
  await part('shell', async () => {
    await open('a')
    n.shell = await ui.run('h1', 'true')
    must(n.shell === mine.ctx.term.a, `another shell: ${n.shell}`)
  })
  await part('counter', () => counter(n))
  await part('agent in a terminal', async () => {
    await open('agent')
    await ui.type(`ping ${label}`)
    mine.heard++
    await ui.see(new RegExp(`stub agent ${mine.agent} heard ping ${label} as number ${mine.heard}\\.`))
  })
  await part('chat', async () => {
    await chatEnds()
    const before = journal()
    await say(`note ${label}`)
    mine.said.push(`note ${label}`)
    await until('an answer', async () => /Stub reply\./.test((await chat().innerText()).split(`note ${label}`)[1] ?? ''), 60000)
    await sleep(3000)
    n.journal = journal()
    const text = await chat().innerText()
    const shown = [...(text.split(`count-up ${label}`)[1] ?? '').matchAll(/Step (\d+):/g)].map((m) => +m[1])
    n.shown = { steps: shown.length, twice: shown.length - new Set(shown).size, last: shown.at(-1) }
    const gone = mine.said.filter((x) => !n.journal.said.includes(x))
    must(!gone.length, `messages missing: ${gone}`)
    must(n.journal.replies > before.replies || before.replies === 0, 'no new answer kept')
    must(n.shown.twice === 0, `${n.shown.twice} steps drawn twice`)
    if (mine.turns && !cut) must(!n.journal.missing.length && n.journal.least === mine.turns && n.journal.most === mine.turns, `steps: ${JSON.stringify(n.journal)} for ${mine.turns} answers`)
  })
  Object.assign(n, facts())
  if (n.servers.length !== 1 || n.daemons.length !== 1) {
    await sleep(20000)
    n.later = facts()
  }
  const now = n.later ?? n
  if (now.servers.length !== 1) wrong.push(`${now.servers.length} servers`)
  if (now.daemons.length !== 1) wrong.push(`${now.daemons.length} terminal daemons`)
  await part('program', () => runningIsPublished(n))
  n.processes = processes()
  must(!wrong.length, wrong.join(' | '))
}
export async function portForward(n) {
  const get = () => fetch('http://127.0.0.1:18123/', { signal: AbortSignal.timeout(4000) }).then((r) => r.text(), () => '')
  const f = await api('window.api.runtimeEnvironments.portForwards.add(arg)', { environmentId: ui.id('h1'), localPort: 18123, remoteHost: '127.0.0.1', remotePort: 8123 })
  n.added = f.localPort
  await until('the page through the forward', async () => /Hello from h1/.test(await get()), 15000)
  await ui.disconnect('h1')
  await sleep(1000)
  n.whileAway = (await get()).length
  await ui.connect('h1')
  await until('the page after a reconnect', async () => /Hello from h1/.test(await get()), 40000)
  const [one] = (await api('window.api.runtimeEnvironments.portForwards.list()')).filter((x) => x.localPort === 18123)
  await api('window.api.runtimeEnvironments.portForwards.remove(arg)', { id: one.id })
  await sleep(1000)
  must((await get()) === '', 'the port still answers after removal')
}
export async function restartApp(before = () => {}) {
  await quit()
  before()
  await start()
  await sleep(4000)
}
export async function memory(n) {
  await sleep(60000)
  n.idle = { ...facts(), processes: processes() }
  await open('a')
  const t = Date.now()
  await ui.run('h1', 'seq 1 1000000', 180000)
  n.outputMs = Date.now() - t
  await sleep(60000)
  n.afterWork = { ...facts(), processes: processes() }
}
