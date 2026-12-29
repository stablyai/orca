// Does Orca's start wake a stopped distro, and what does it? Every call of the main process that can reach a distro (trace-wsl.cjs, with stacks) and every process on the machine that opens a path in it or starts wsl.exe (filetrace.ps1). A start by the test itself is ruled out first.
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cases, verdict } from './mv.mjs'
const { step, log, js, sleep } = q, D = 'qarun', J = (x, n = 1500) => String(JSON.stringify(x)).slice(0, n), TAG = 'wake', PROJECT = '\\\\wsl.localhost\\' + D + '\\home\\u\\wake\\cw', W = 'C:\\wake\\app'
const up = () => q.running().split(',').includes(D), ft = (d) => q.sh('pwsh', ['-NoProfile', '-File', join(q.here, 'filetrace.ps1'), d, q.tmp, 'P9Rdr|wsl\\.localhost|wsl\\$|' + D], 240000), lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : [])
async function stop() { q.wsl('--terminate', D); let since = Date.now(); const t = since; while (Date.now() - t < 90000 && Date.now() - since < 20000) { if (up()) { log(`runs again ${Date.now() - since} ms after the stop; stopped again`); since = Date.now(); q.wsl('--terminate', D) } await sleep(700) } if (up()) throw new Error('SETUP: does not stay stopped') }
async function watch(ms) { const t = Date.now(); let first = null, looks = 0; while (Date.now() - t < ms) { looks++; if (up()) first ??= Date.now(); await sleep(500) } return { first, looks } }
const clock = (t) => new Date(t).toISOString().slice(11, 23)
/** One start with the distro stopped, recorded until 60 s after the window is ready. */
async function start(name, tag = TAG) {
  await stop(); const c = await watch(60000); log(`CONTROL ${name}: 60 s without Orca, ${c.looks} looks: ${c.first ? 'RUNS, so this start proves nothing' : 'stays stopped'}`); if (c.first) return verdict(name, null, 'the distro starts without Orca')
  const TRACE = join(q.out, `trace-${name.replace(/\W+/g, '-')}.jsonl`); log('file trace ' + ft('start').slice(-200)); const quiet = await watch(8000); if (quiet.first) { ft('stop'); return verdict(name, null, 'the distro starts while only the file trace runs') }
  log('agent processes before the start ' + J(agents()));
  let on = true, first = null; const eyes = (async () => { while (on) { if (up()) first ??= Date.now(); await sleep(400) } })(), t0 = Date.now(); log(`Orca's process starts at ${clock(t0)}`)
  const s = await q.startApp(tag, { ORCA_WSL_MOVE_AUTO: '0', QA_PRELOAD: join(q.here, 'trace-wsl.cjs'), QA_TRACE: TRACE, QA_TRACE_LIST: '1' }), ready = Date.now(); log(`${s}, ready after ${ready - t0} ms`); await sleep(95000); on = false; await eyes; log('agent processes 95 s after it ' + J(agents()))
  const front = await js(`const s=g(),w=Object.values(s.worktreesByRepo).flat().find(w=>w.id===s.activeWorktreeId);return {front:w?.path??null,tabs:Object.entries(s.unifiedTabsByWorktree).filter(([,v])=>v.length).map(([k,v])=>[k.replace(/^[0-9a-f-]+::/,''),v.map(t=>t.contentType)])}`).catch(String), files = ft('stop')
  const calls = lines(TRACE).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }).filter((x) => x.k !== 'loaded'), reach = calls.filter((x) => !/--list|--status|--version/.test(x.a)), before = first ? reach.filter((x) => x.t <= first) : reach
  verdict(name + ': the distro stays stopped', first === null, { firstSeenAfterMs: first && first - t0, readyAfterMs: ready - t0, calls: calls.length, reach: reach.length, front })
  log(`main process, calls that can reach a distro ${first ? 'until it was seen running' : 'in the whole time'}: ${before.length}`); for (const x of before.slice(0, 12)) log(`  +${x.t - t0} ms ${x.k} ${x.a.slice(0, 300)}\n${x.s.split('\n').slice(0, 14).join('\n')}`)
  log(`lists: ${calls.filter((x) => /--list|--status|--version/.test(x.a)).map((x) => `+${x.t - t0} ${x.a.slice(-40)}`).join(' | ').slice(0, 1500)}`); log(`whole machine, seen running at ${first ? clock(first) : 'never'}\n` + files.slice(0, 30000))
}
const quit = async () => log(await q.quitApp())
async function project(path, open) { const r = await step('add ' + path, () => q.addProject(path, 'git'), 300); if (!r?.id) throw new Error('SETUP: no project ' + path); if (open) await q.openWorkspace(r.id); return r.id }
async function chat(text) { for (let i = 0; i < 4; i++) { const c = await step('new chat', () => q.newChat(text), 300); if (!/NOCARD|NOCHAT/.test(J(c))) return; await q.esc(); await sleep(4000) } throw new Error('SETUP: no chat') }
const C = {
  'empty profile': async () => { await start('1 empty profile', 'wake0'); await quit() },
  'growing profile': async () => {
    q.hold(D); log(q.guest(D, 'guest-811.sh', 'wake', 'unusedwake', '', '').slice(0, 200)); mkdirSync(W, { recursive: true }); q.sh('git', ['init', '-q', '-b', 'main', W]); q.sh('git', ['-C', W, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'])
    const open = async () => step('open Orca, distro running', () => q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' }))
    await open(); await step('settings', q.basics); const win = await project(W, true); await chat('turn-1 windows'); await sleep(3000); await quit(); await start('2 only the C: workspace with a chat'); await quit()
    q.hold(D); await open(); const wsl = await project(PROJECT, false); await q.openWorkspace(win); await sleep(3000); await quit(); await start('3 and a WSL project that was never opened, C: in front'); await quit()
    q.hold(D); await open(); await q.openWorkspace(wsl); await sleep(6000); await q.openWorkspace(win); await sleep(3000); await quit(); await start('4 and its terminal tab, C: in front'); await quit()
    q.hold(D); await open(); await q.openWorkspace(wsl); await sleep(4000); await chat('turn-1 wsl'); await sleep(4000); await q.openWorkspace(win); await sleep(3000); await quit(); await start('5 and a WSL chat, C: in front'); await quit()
    await start('6 the same once more'); await quit()
  }
}
/** only the profile that wakes the distro, for the stack of the call that does it */
const S = { 'saved WSL chat': async () => {
  q.hold(D); log(q.guest(D, 'guest-811.sh', 'wake', 'unusedwake', '', '').slice(0, 200)); mkdirSync(W, { recursive: true }); q.sh('git', ['init', '-q', '-b', 'main', W]); q.sh('git', ['-C', W, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'])
  await step('open Orca, distro running', () => q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); const win = await project(W, true), wsl = await project(PROJECT, false); await q.openWorkspace(wsl); await sleep(4000); await chat('turn-1 wsl'); await sleep(4000); await q.openWorkspace(win); await sleep(3000); await quit()
  await start('5 a saved WSL chat, C: in front'); await quit(); await start('6 the same once more'); await quit()
} }
// After a start with the distro stopped: does the kept agent come back, once, and does a message get one answer?
const INPUTS = q.agentLog, pidsOf = (t) => [...new Set(lines(INPUTS).filter((l) => / (PROMPT|RESUME|QUEUED) /.test(l) && l.includes(t)).map((l) => /pid=(\d+)/.exec(l)?.[1]))], agents = () => q.sh('tasklist', ['/FI', 'IMAGENAME eq claude.exe', '/FO', 'CSV', '/NH']).split('\n').map((l) => /^"claude\.exe","(\d+)"/.exec(l)?.[1]).filter(Boolean)
const until = async (f, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return Date.now() - t; await sleep(500) } return null }
const calls = () => lines(join(q.out, `trace-${cur.replace(/\W+/g, '-')}.jsonl`)).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } })
const versions = (since) => calls().filter((x) => x.t >= since && (/in a distro folder/.test(x.k) || /[kK]eptAgent|rebind|acquireClaudeSession/.test(x.s))).map((x) => `+${x.t - since} ms ${x.a.slice(0, 120)}`)
let cur = ''
const showChat = (label) => js(`const e=Object.entries(g().unifiedTabsByWorktree).flatMap(([k,v])=>v.map(t=>[k,t])).find(([,t])=>t.contentType==='agent-session'&&String(t.label).includes(A.l));if(!e)return 'NO TAB';g().setActiveWorktree(e[0]);await zz(1500);g().activateTab?.(e[1].id);await zz(5000);const b=document.body.innerText;return {tab:e[1].label,history:(b.match(/(turn-1 (wsl|windows)|Finished turn-1[^\\n]*)/g)||[]).slice(-6)}`, { l: label })
/** sends in the chat on screen and counts: answers, processes that got it, what the agent still remembers */
async function sendOnce(t, token, label, ms = 90000) { const first = pidsOf(label), said = await q.say(token, 1500), at = await until(() => pidsOf(token).length > 0, ms); await sleep(20000); const l = lines(INPUTS).filter((x) => x.includes(' PROMPT ') && x.includes(token)), page = await js(`return (document.body.innerText.match(/I remember [^\\n]*/g)||[]).slice(-1)[0]??null`); await q.shot(token); return { t, afterMs: at, turns: l.length, agentsThatGotIt: pidsOf(token), agentBefore: first, sameAgent: pidsOf(token).every((p) => first.includes(p)), page, runningAgents: agents(), composer: J(said, 200) } }
async function startAnd(name) { cur = name; await start(name); return versions(0).length === 0 }
const after = {
  'terminal through Orca': async (ids) => {
    const ok = await startAnd('7 before a terminal through Orca'); verdict('7 no agent call into the distro folder while it is stopped', ok, versions(0).length); if (up()) await stop()
    const t = Date.now(); log('open the WSL workspace and a terminal ' + J(await js(`g().setActiveWorktree((g().worktreesByRepo[A.r]||[])[0].id);await zz(2000);const t=(g().tabsByWorktree[g().activeWorktreeId]||[])[0];if(t)g().setActiveTab?.(t.id);else g().createTab(g().activeWorktreeId);await zz(1000);return document.body.innerText.slice(-200)`, { r: ids.wsl }))); const ran = await until(up, 60000), back = ran === null ? null : await until(() => versions(t).length > 0, 90000)
    verdict('7 a terminal through Orca starts the distro, the chat gets its agent back', ran === null ? null : back !== null, { distroUpAfterMs: ran, agentBackMsLater: back, calls: versions(t) }); const c = await showChat('turn-1 wsl'); verdict('7 the chat shows its history', typeof c === 'string' ? null : c.history.length > 0, c); const s = await sendOnce('7', 'turn-7 after-terminal', 'turn-1 wsl'); verdict('7 the next message is answered once by the same agent', s.turns === 1 && s.sameAgent, s); await quit()
  },
  'started outside': async () => {
    await startAnd('8 before a start outside Orca'); if (up()) await stop(); const t = Date.now(); q.hold(D); await until(up, 30000); const back = await until(() => versions(t).length > 0, 330000); verdict('8 the distro is started outside Orca, nothing clicked: the chat gets its agent back', back !== null, { agentBackMs: back ?? 'not in 330 s', calls: versions(t) })
    const c = await showChat('turn-1 wsl'); verdict('8 the chat shows its history', typeof c === 'string' ? null : c.history.length > 0, c); const s = await sendOnce('8', 'turn-8 after-outside', 'turn-1 wsl'); verdict('8 the next message is answered once by the same agent', s.turns === 1 && s.sameAgent, s); await quit()
  },
  'send while stopped': async () => {
    await startAnd('9 before a send'); if (up()) await stop(); const c = await showChat('turn-1 wsl'); log('chat opened, distro ' + (up() ? 'RUNS' : 'still stopped') + ' ' + J(c)); const was = up(), s = await sendOnce('9', 'turn-9 while-stopped', 'turn-1 wsl', 120000); verdict('9 a message to the chat in the stopped distro starts it and is answered once', s.turns === 1 && up(), { ...s, startedByOpening: was }); verdict('9 one agent for the chat', s.agentsThatGotIt.length === 1, { got: s.agentsThatGotIt, running: s.runningAgents }); await quit()
  },
  'chat on C:': async () => { await startAnd('10 for the chat on C:'); if (up()) await stop(); const c = await showChat('turn-1 windows'), s = await sendOnce('10', 'turn-10 on-windows', 'turn-1 windows'); verdict('10 the chat on C: is back at start, answered once by the same agent', typeof c === 'string' ? null : s.turns === 1 && s.sameAgent, { ...s, shown: c, distro: up() ? 'RUNS' : 'stopped' }); await quit() }
}
/** a WSL chat is saved, C: in front; the C: chat comes only for the last part, so that its version check can't hide the other */
const G = { 'after the start': async () => {
  q.hold(D); log(q.guest(D, 'guest-811.sh', 'wake', 'unusedwake', '', '').slice(0, 200)); mkdirSync(W, { recursive: true }); q.sh('git', ['init', '-q', '-b', 'main', W]); q.sh('git', ['-C', W, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'])
  await step('open Orca, distro running', () => q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); const win = await project(W, true), wsl = await project(PROJECT, false); await q.openWorkspace(wsl); await sleep(4000); await chat('turn-1 wsl'); await sleep(4000); await q.openWorkspace(win); await sleep(3000); await quit(); log('agents after quit ' + J(agents()))
  for (const [n, f] of Object.entries(after)) try { log('--- ' + n); if (n === 'chat on C:') { q.hold(D); await q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' }); await q.openWorkspace(win); await sleep(3000); await chat('turn-1 windows'); await sleep(4000); await quit() } else { q.hold(D); await q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' }); await sleep(8000); await q.openWorkspace(win); await sleep(3000); await quit() } await f({ win, wsl }) } catch (e) { verdict(n, null, String(e.stack).slice(0, 400)); await quit().catch(() => '') }
} }
export async function run(only) { app(); log('stand-in agent ' + q.buildAgent()); await cases(...Object.entries(only === 'chat' ? S : only === 'fix' ? G : C)) }
