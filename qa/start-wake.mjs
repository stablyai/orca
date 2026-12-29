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
// #90915, after a start with the distro stopped: the chat's tab, a real terminal, Stop and close of the waiting chat
const kept = () => pidsOf('turn-1 wsl').concat(pidsOf('turn-')).filter((p, i, a) => a.indexOf(p) === i && agents().includes(p)), gone = (pids, ms = 30000) => until(() => !agents().some((p) => pids.includes(p)), ms)
const page = () => js(`const v=[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length).map(b=>b.getAttribute('aria-label')||b.innerText.trim()),s=document.querySelector('[data-native-chat-critical-action=stop]');return {stop:s?[s.getAttribute('aria-label'),s.disabled]:null,chat:(document.body.innerText.match(/(Working|Worked|Thinking|Stopp)[^\\n]*/g)||[]).slice(-3),dialogs:[...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast]')].map(e=>e.innerText.slice(0,300)),composerButtons:v.slice(-6),tail:document.body.innerText.slice(-300)}`)
const popups = () => js(`const o=[];for(const b of [...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&/^(Got it|Later)$/.test(b.innerText.trim()))){o.push(b.innerText.trim());b.click();await zz(700)}return o`)
async function outside() { const t = Date.now(); q.hold(D); await until(up, 30000); return t }
const T = {
  'tab, distro started outside': async () => {
    await startAnd('11 before the tab is opened after an outside start'); if (up()) await stop(); const t = await outside(), early = versions(t), t1 = Date.now(), c = await showChat('turn-1 wsl'), back = await until(() => versions(t).length > 0, 60000)
    verdict('11 distro started outside Orca, then the tab opened: the agent is back within 10 s of the click', back === null ? false : early.length ? null : Date.now() - t1 < 16000, { msFromOpeningTheTab: calls().filter((x) => x.t >= t && versions(x.t).length).map((x) => x.t - t1).slice(0, 2), firstCalls: versions(t1), beforeTheTab: early, shown: c }); const s = await sendOnce('11', 'turn-11 tab-outside', 'turn-1 wsl'); verdict('11 the next message is answered once by the same agent', s.turns === 1 && s.sameAgent, s); await quit()
  },
  'tab, distro stopped': async () => {
    await startAnd('12 before the tab is opened, distro stopped'); if (up()) await stop(); const t = Date.now(), c = await showChat('turn-1 wsl'), w = await watch(75000); await q.shot('12-tab-stopped'); verdict('12 the tab opened while the distro is stopped: it stays stopped', w.first === null, { startedAfterMs: w.first && w.first - t, calls: versions(t), shown: c, page: await page() }); if (up()) await stop()
    const t2 = await outside(), back = await until(() => versions(t2).length > 0, 330000); verdict('12 then the distro is started outside, tab already open: the agent is back', back !== null, { afterMs: back, calls: versions(t2) }); const s = await sendOnce('12', 'turn-12 tab-stopped', 'turn-1 wsl'); verdict('12 the next message is answered once by the same agent', s.turns === 1 && s.sameAgent, s); await quit()
  },
  'new terminal': async (ids) => {
    await startAnd('13 before a new terminal in Orca'); if (up()) await stop(); const t = Date.now(); log('new terminal ' + J(await js(`const w=(g().worktreesByRepo[A.r]||[])[0].id;g().setActiveWorktree(w);await zz(1500);const t=g().createTab(w);await zz(500);if(t?.id)g().setActiveTab?.(t.id);await zz(3000);return [t?.id,document.body.innerText.slice(-300)]`, { r: ids.wsl }))); let ran = await until(up, 45000); await q.shot('13-terminal')
    const back = ran === null ? null : await until(() => versions(t).length > 0, 90000); verdict('13 a new terminal in Orca starts the distro, the chat gets its agent back', ran === null ? null : back !== null, { distroUpAfterMs: ran, calls: versions(t) }); const c = await showChat('turn-1 wsl'), s = await sendOnce('13', 'turn-13 terminal', 'turn-1 wsl'); verdict('13 the next message is answered once by the same agent', s.turns === 1 && s.sameAgent, { ...s, shown: c }); await quit()
  }
}
const P = {
  'Stop with a turn still running': async (ids) => {
    q.hold(D); await q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' }); await sleep(8000); await showChat('turn-1 wsl'); log('long turn ' + J(await q.say('turn-14 slowest', 4000), 300)); log('while it works ' + J(await page())); await q.openWorkspace(ids.win); await sleep(2000); await quit(); await startAnd('14 before Stop'); if (up()) await stop()
    const pids = kept(); log('kept agents ' + J(pids)); const t = Date.now(), c = await showChat('turn-1 wsl'); log('popups ' + J(await popups())); const p = await page(); await q.shot('14-before-stop'); log('PAGE before Stop ' + J(p)); verdict('14 the waiting chat with a running turn shows a Stop button', p.stop ? true : null, p); const w0 = up()
    if (p.stop) log('Stop ' + await q.click(q.rect(`document.querySelector('[data-native-chat-critical-action=stop]')`))); else { log('no Stop button; Escape in the composer instead'); await q.click(q.rect(`composer()`)); await q.esc() }
    const end = pids.length ? await gone(pids) : null; await sleep(1500); await q.shot('14-after-stop'); log('PAGE after Stop ' + J(await page())); const w = await watch(60000)
    verdict(`14 ${p.stop ? 'Stop' : 'Escape'} ends the waiting agent`, !pids.length ? null : p.stop ? end !== null : null, { pids, endedAfterMs: end, running: agents() }); verdict('14 the distro stays stopped', !w0 && w.first === null, { startedAfterMs: w.first && w.first - t, runningBefore: w0 }); if (up()) await stop()
    const t2 = await outside(); await sleep(75000); const re = versions(t2); verdict('14 the distro is started later: nothing reconnects', end === null ? null : !re.length && !agents().some((x) => pids.includes(x)), { calls: re, running: agents() }); await showChat('turn-1 wsl'); const s = await sendOnce('14', 'turn-15 after-stop', 'turn-1 wsl'); verdict('14 the next message is answered once', s.turns === 1 && s.agentsThatGotIt.length === 1, s); await quit()
  },
  'close': async () => {
    await startAnd('15 before the close'); if (up()) await stop(); const pids = kept(); log('kept agents ' + J(pids)); const c = await showChat('turn-1 wsl'); log('popups ' + J(await popups())); await q.shot('15-before-close'); log('PAGE before the close ' + J(await page())); const w0 = up(), X = `[...document.querySelectorAll('[data-tab-close-button]')].find(b=>b.getClientRects().length&&/turn-1 wsl/.test(b.getAttribute('aria-label')))`, t = Date.now()
    log('hover ' + await q.hover(q.rect(X))); await sleep(500); const k = await q.click(q.rect(X)); await sleep(2500); await q.shot('15-after-click'); const p = await page(); log('PAGE after the click ' + k + ' ' + J(p)); if (p.dialogs.length) { log('confirm ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^(Close|Stop|End)/.test(b.innerText.trim()))`))) }
    const end = pids.length ? await gone(pids) : null, left = await js(`return Object.values(g().unifiedTabsByWorktree).flat().filter(t=>t.contentType==='agent-session').map(t=>t.label)`), w = await watch(60000); await q.shot('15-closed')
    verdict('15 closing the waiting chat ends its agent', !pids.length || !/clicked/.test(k) ? null : end !== null, { click: k, pids, endedAfterMs: end, running: agents(), tabsLeft: left }); verdict('15 the distro stays stopped', !w0 && w.first === null, { startedAfterMs: w.first && w.first - t, runningBefore: w0, shown: c }); if (up()) await stop()
    const t2 = await outside(); await sleep(75000); verdict('15 the distro is started later: nothing reconnects', end === null ? null : !versions(t2).length && !agents().some((x) => pids.includes(x)), { calls: versions(t2), running: agents() }); await quit()
  }
}
const prepared = (cases) => ({ prepared: async () => {
  q.hold(D); log(q.guest(D, 'guest-811.sh', 'wake', 'unusedwake', '', '').slice(0, 200)); mkdirSync(W, { recursive: true }); q.sh('git', ['init', '-q', '-b', 'main', W]); q.sh('git', ['-C', W, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'])
  await step('open Orca, distro running', () => q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics); const win = await project(W, true), wsl = await project(PROJECT, false); await q.openWorkspace(wsl); await sleep(4000); await chat('turn-1 wsl'); await sleep(4000); await q.openWorkspace(win); await sleep(3000); await quit(); log('agents after quit ' + J(agents()))
  let first = true; for (const [n, f] of Object.entries(cases)) try { log('--- ' + n); if (!first) { q.hold(D); await q.startApp(TAG, { ORCA_WSL_MOVE_AUTO: '0' }); await sleep(8000); await q.openWorkspace(win); await sleep(3000); await quit() } first = false; await f({ win, wsl }) } catch (e) { verdict(n, null, String(e.stack).slice(0, 500)); await quit().catch(() => '') }
} })
export async function run(only) { app(); log('stand-in agent ' + q.buildAgent()); await cases(...Object.entries(only === 'chat' ? S : only === 'fix' ? G : only === 'tabs' ? prepared(T) : only === 'stop' ? prepared(P) : C)) }
