// #84350: a bot with a linked project under \\wsl.localhost must not start its stopped distro for the skill list. Bridge online, stand-in agent only
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { U, add, begin, cases, js, log, q, step, verdict } from './mv.mjs'
import { linuxAgent } from './paired.mjs'
const W = 'botsk', TAG = 'bs', CX = U(W, 'cx'), J = (x, n = 1500) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun'), setup = (w) => { throw new Error('SETUP: ' + w) }
const rpc = (method, params) => js(`return await window.api.runtime.call({method:A.method,params:A.params}).catch(e=>({ok:false,error:'ERR '+e.message}))`, { method, params })
const need = (what, r) => { log(`${what}: ${J(r, 900)}`); if (!r?.ok) setup(what); return r.result }
const agent = () => { try { return q.agentLogAll() } catch { return [] } }
const appLog = () => readdirSync(q.out).filter((f) => f.startsWith(`app-${TAG}`)).sort().map((f) => readFileSync(join(q.out, f), 'utf8')).join('\n').split('\n')
const skillErrors = (from) => appLog().slice(from).filter((l) => /skill/i.test(l) && /fail|could not|error|unread|EEXIST|ENOENT|EPERM|UNKNOWN|EINVAL/i.test(l)).map((l) => l.slice(0, 400))
const folders = () => q.stateFiles(TAG).filter((f) => /bot-linked-skills/.test(f)).slice(0, 10)
/** the distro is stopped and stayed so for 40 s without anybody asking for it */
async function stopped() { for (let i = 0; i < 4; i++) { q.wsl('--terminate', 'qarun'); let since = Date.now(); for (const t = Date.now(); Date.now() - t < 120000; await q.sleep(500)) { if (up()) since = Date.now(); if (Date.now() - since > 40000) return } log('the distro came back by itself') } setup('the distro does not stay stopped') }
async function watch(ms) { for (const t = Date.now(); Date.now() - t < ms; await q.sleep(400)) if (up()) return Date.now() - t; return null }
async function chat(bot, prompt, title) {
  const n = agent().length, from = appLog().length, t0 = Date.now(), made = await rpc('bots.session.start', { botId: bot }); log(`${title}: start ${J(made)}`); if (!made?.ok) return { made, said: [], errors: skillErrors(from) }
  const id = made.result.sessionId; log('open ' + J(await rpc('bots.chats.open', { botId: bot, chatId: id, focus: true }))); await q.sleep(5000); log('say ' + J(await q.say(prompt, 12000), 900)); await q.sleep(4000); await q.shot(title.replace(/\W+/g, '-'))
  return { id, ms: Date.now() - t0, said: agent().slice(n).filter((x) => / (START|RESUME|PROMPT|FINISH) /.test(x)).map((x) => x.slice(0, 300)), errors: skillErrors(from) }
}
const answered = (r, key) => r.said.some((x) => x.includes('PROMPT') && x.includes(key)) && r.said.some((x) => x.includes('FINISH'))
async function go() {
  await begin(TAG, W, ['cx'], async () => { log('windows agent ' + q.buildAgent()); linuxAgent() })
  log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `mkdir -p /home/u/${W}/cx/.claude/skills/qa-skill && printf -- '---\\nname: qa-skill\\ndescription: A made-up skill for this test\\n---\\nSay hello.\\n' > /home/u/${W}/cx/.claude/skills/qa-skill/SKILL.md; find /home/u/${W}/cx/.claude`))
  const cx = await add(CX); if (!cx?.id) setup('the project was not added')
  log('settings ' + J(await js(`await g().updateProject('repo:'+A.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await zz(1500);return g().wslBridgeOffline??null`, { id: cx.id })))
  const scan = need('scan while running', await rpc('bots.skillProjects.scan', { repoIds: [cx.id] })); if (!/qa-skill/.test(J(scan))) setup('the skill is not found while the distro runs')
  const bot = need('bot', await rpc('bots.create', { name: 'Qabot', agent: 'claude' })).bot.id; need('link', await rpc('bots.update', { botId: bot, updates: { skillProjects: [cx.id] } })); await q.sleep(15000)
  const auto = need('automation', await rpc('automation.create', { name: 'qa-bot-run', prompt: 'turn-1 edit-7', agentId: 'claude', bot: { botId: bot, runsIn: 'new', resultsTo: 'none' }, rrule: 'FREQ=DAILY;BYHOUR=3;BYMINUTE=0', dtstart: Date.now(), enabled: true })).automation.id
  log('linked folders ' + J(folders()))
  await js(`g().openSettingsPage?.();await zz(2000);return 1`); await stopped()
  let from = appLog().length; let r = await chat(bot, 'turn-1 edit-1', 'bot chat, distro stopped'), on = await watch(30000); log(`bot chat, distro stopped: ${J(r, 3000)}`)
  verdict('bot chat with a stopped distro: the distro stays stopped', on === null, { startedAfter: on }); verdict('bot chat with a stopped distro: the bot answers', answered(r, 'edit-1'), { said: r.said, errors: r.errors })
  await stopped(); await js(`g().openSettingsTarget({pane:'bots',repoId:null,sectionId:A.bot});g().openSettingsPage();await zz(4000);return 1`, { bot }); const c = await q.click(q.rect(`[...document.querySelectorAll('button,[role=button],a')].find(b=>b.offsetParent&&/^Skills\\b/.test(b.innerText.trim()))`)); log('Skills row ' + c); on = await watch(30000)
  const text = await js(`return document.body.innerText.replace(/\\n+/g,' | ').slice(0,5000)`); await q.shot('skill-settings-stopped'); log('skill settings say ' + J(text, 4000)); if (/NOT FOUND/.test(c) || !/cx/.test(String(text))) verdict('skill settings', null, 'the page did not open'); else { verdict('skill settings with a stopped distro: the distro stays stopped', on === null, { startedAfter: on }); log(`RESULT the page says the distro is not running: ${/qarun.{0,3} is not running/.test(text)}, "No skills in this project yet": ${/No skills in this project/.test(text)}`) }
  await js(`g().setActiveView('terminal');await zz(1000);return 1`); await stopped(); const n = agent().length; from = appLog().length; log('run now ' + J(await rpc('automation.runNow', { id: auto }))); on = await watch(60000); await q.shot('scheduled-run-stopped')
  const runs = await rpc('automation.runs', { automationId: auto }); log('runs ' + J(runs?.result?.runs?.map((x) => [x.status, x.error ?? null, x.sessionKind]))); const ran = agent().slice(n).filter((x) => /PROMPT|FINISH/.test(x)); verdict('scheduled bot run with a stopped distro: the distro stays stopped', ran.length || on !== null ? on === null : null, { startedAfter: on, ran: ran.map((x) => x.slice(0, 250)), errors: skillErrors(from) })
  await js(`g().setActiveView('terminal');return 1`); q.hold('qarun'); await q.sleep(20000)
  for (const k of [1, 2]) { r = await chat(bot, `turn-1 edit-2${k}`, `bot chat ${k}, distro running`); log(`bot chat ${k}, distro running: ${J(r, 3000)}`); log('linked folders ' + J(folders())); verdict(`bot chat ${k} with a running distro: answers, no error from the skill sync`, answered(r, `edit-2${k}`) && !r.errors.length, { said: r.said, errors: r.errors }) }
  log('all skill lines of the app\n' + skillErrors(0).join('\n'))
}
export async function run() { await cases(['bot with a linked WSL project', go]) }
