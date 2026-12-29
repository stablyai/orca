// Do a bot chat, a bot group and `bot new-chat` leave a stopped distro stopped, with a WSL workspace known to Orca and the default runtime in that distro? Bridge online, stand-in agents
import { existsSync, readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { U, add, app, cases, js, log, off, q, step, verdict } from './mv.mjs'
import { linuxAgent } from './paired.mjs'
const W = 'botwk', TAG = 'bw', CX = U(W, 'cx'), J = (x, n = 1500) => String(JSON.stringify(x)).slice(0, n), up = () => q.running().split(',').includes('qarun'), setup = (w) => { throw new Error('SETUP: ' + w) }
const TRACE = join(q.out, 'trace-bots.jsonl'), ENV = { ...off, QA_PRELOAD: join(q.here, 'trace-wsl.cjs'), QA_TRACE: TRACE }, CLI = join(q.root, 'out', 'cli', 'index.js'), LAUNCH = join(q.bin, 'claude-stand-in.jsonl')
const rpc = (method, params) => js(`return await window.api.runtime.call({method:A.method,params:A.params}).catch(e=>({ok:false,error:'ERR '+e.message}))`, { method, params })
const need = (what, r) => { log(`${what}: ${J(r, 900)}`); if (!r?.ok) setup(what); return r.result }
const agent = () => { try { return q.agentLogAll() } catch { return [] } }, launches = () => (existsSync(LAUNCH) ? readFileSync(LAUNCH, 'utf8').split('\n').filter(Boolean) : [])
const calls = (t0) => (existsSync(TRACE) ? readFileSync(TRACE, 'utf8').split('\n') : []).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }).filter((c) => c.t >= t0 && !/loaded|exit/.test(c.k))
const who = (t0, n = 5) => { const c = calls(t0); log(`CALLS that can reach a distro: ${c.length}`); for (const x of c.slice(0, n)) log(`  +${x.t - t0} ms ${x.k} ${x.a.slice(0, 260)}\n${x.s.split('\n').slice(0, 14).join('\n')}`) }
/** the distro is stopped and stayed so for 30 s without anybody asking for it */
async function stopped() { for (let i = 0; i < 4; i++) { q.wsl('--terminate', 'qarun'); let since = Date.now(); for (const t = Date.now(); Date.now() - t < 100000; await q.sleep(500)) { if (up()) since = Date.now(); if (Date.now() - since > 30000) return } log('the distro came back by itself') } setup('the distro does not stay stopped') }
async function watch(ms, t0) { for (const t = Date.now(); Date.now() - t < ms; await q.sleep(400)) if (up()) return Date.now() - t0; return null }
/** Stops the distro, does it, and says whether the distro started. `did` tells from the agents' new log lines that the step really happened. */
async function test(name, act, did, ms = 45000) {
  await stopped(); log(`RUNNING before ${name}: ${q.wsl('--list', '--running').replace(/\s+/g, ' ')}`); const n = agent().length, t0 = Date.now(); let r
  try { r = await act() } catch (e) { r = 'THREW ' + String(e.stack).slice(0, 500) } log(`${name}: ${J(r, 1500)}`)
  const on = await watch(ms, t0), lines = agent().slice(n).filter((x) => /START|RESUME|PROMPT|FINISH|hands/.test(x)).map((x) => x.slice(0, 260)), ok = did(lines, r); await q.shot(name.replace(/\W+/g, '-')); log(`RUNNING after ${name}: ${q.wsl('--list', '--running').replace(/\s+/g, ' ')}`)
  if (on !== null) who(t0); else log(`calls that name a distro ${calls(t0).length}`)
  verdict(`${name}: the distro stays stopped`, on !== null ? false : ok ? true : null, { startedAfterMs: on, happened: ok, agents: lines }); return r
}
const answered = (key, times = 1) => (l) => l.filter((x) => /FINISH/.test(x)).length >= times && l.some((x) => x.includes(key))
async function go() {
  app(); q.hold('qarun'); log(q.guest('qarun', 'guest-mv.sh', W, 'cx')); log('windows agent ' + q.buildAgent()); linuxAgent(); if (!existsSync(CLI)) log('build the command: ' + q.sh('cmd', ['/c', `cd /d ${q.root} && pnpm run build:cli`], 900000).slice(-300))
  await step('start app', () => q.startApp(TAG, ENV)); await step('settings', q.basics); const cx = await add(CX); if (!cx?.id) setup('the project was not added')
  log('default runtime ' + J(await js(`await g().updateSettings({localWindowsRuntimeDefault:{kind:'wsl',distro:'qarun'}});await zz(2500);return [g().settings.localWindowsRuntimeDefault,g().settings.experimentalWslHosts,g().repos.map(r=>r.path)]`)))
  const bots = {}; for (const n of ['Alpha', 'Beta']) bots[n] = need('bot ' + n, await rpc('bots.create', { name: n, agent: 'claude' })).bot.id
  const first = need('first chat', await rpc('bots.chat.open', { botId: bots.Alpha })).sessionId; await q.sleep(15000)
  const group = need('group', await rpc('bots.groups.create', { name: 'Room', botIds: Object.values(bots), openTab: true })).group; await q.sleep(5000)
  // with the distro running: where do the bots' agents run?
  const said = async (chat, text) => { log('open ' + J(await rpc('bots.chats.open', { botId: bots.Alpha, chatId: chat, focus: true }))); await q.sleep(4000); return q.say(text, 9000) }
  let n = agent().length; log('say, distro running ' + J(await said(first, 'turn-1 while-running'), 600)); await q.sleep(5000); log('agents with the distro running ' + J(agent().slice(n), 1500))
  const revision = async () => need('groups', await rpc('bots.groups.list', null)).groups.find((x) => x.id === group.id)?.revision ?? group.revision, post = async (text) => rpc('bots.groups.send', { groupId: group.id, revision: await revision(), messageId: randomUUID(), text })
  const cli = async (args) => { const k = launches().length; log('say ' + J(await q.say(`run: node "${CLI}" ${args}`, 12000), 500)); await q.sleep(4000); return launches().slice(k).filter((l) => l.includes('"output"')).map((l) => l.slice(0, 900)) }
  await test('nothing done', async () => 'control', () => true)
  await test('a message in the bot chat, its agent running', () => said(first, 'turn-1 key-one'), answered('key-one'))
  await test('a second bot chat is started and gets a message', async () => { const r = await rpc('bots.session.start', { botId: bots.Alpha }); if (!r?.ok) return r; return [r.result, await said(r.result.sessionId, 'turn-1 key-two')] }, answered('key-two'))
  await test('a post in the group, both bots answer', () => post('@Alpha @Beta turn-1 key-three'), answered('key-three', 2))
  await test('one bot hands over to the other in the group', () => post('@Alpha hand-over-to Beta'), (l) => l.some((x) => /hands over|hand-over-to/.test(x)) && l.filter((x) => /FINISH/.test(x)).length >= 2)
  await test('bot new-chat by the bot itself in its chat', async () => { log('open ' + J(await rpc('bots.chats.open', { botId: bots.Alpha, chatId: first, focus: true }))); await q.sleep(4000); return cli('bot new-chat --json') }, (l, r) => /\\"ok\\": ?true/.test(J(r)))
  await test('bot new-chat for the other bot, by its name', () => cli('bot new-chat --bot Beta --json'), (l, r) => /\\"ok\\": ?true/.test(J(r)))
  let home; await test('the new Home Chat is opened and gets a message', async () => { const r = await rpc('bots.chat.open', { botId: bots.Alpha }); home = r?.result?.sessionId; return [home !== first, await said(home, 'turn-1 key-four')] }, answered('key-four'))
  await test('new Home Chat from the app (bots.chat.reset)', () => rpc('bots.chat.reset', { botId: bots.Alpha }), (l, r) => r?.ok === true)
  log(await q.quitApp()); await q.killApp().catch(() => '')
  await test('app start with bots', () => step('start app, distro stopped', () => q.startApp(TAG, ENV)), () => true, 60000)
  await test('a message in the bot chat after the app start', async () => { const r = await rpc('bots.chat.open', { botId: bots.Alpha }); return [r, await said(r?.result?.sessionId, 'turn-1 key-five')] }, answered('key-five'))
  await test('a post in the group after the app start', () => post('@Alpha hand-over-to Beta'), (l) => l.filter((x) => /FINISH/.test(x)).length >= 2)
  log('settings at the end ' + J(await js(`return [g().settings.localWindowsRuntimeDefault,g().repos.map(r=>r.path)]`)))
}
export async function run() { await cases(['bots and a stopped distro', go]) }
