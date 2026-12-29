// #90668: agent mail and the automatic resume must not start a stopped distro, and every message arrives exactly once. Stand-in agents; a chat on C: is the sender
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cases, verdict } from './mv.mjs'
const { step, log, js, sleep } = q, D = 'qarun', E = 'qastop', TRACE = join(q.out, 'trace-mail.jsonl'), ENV = { ORCA_WSL_MOVE_AUTO: '0', QA_PRELOAD: join(q.here, 'trace-wsl.cjs'), QA_TRACE: TRACE }, J = (x, n = 1500) => String(JSON.stringify(x)).slice(0, n)
const CLI = join(q.root, 'out', 'cli', 'index.js'), INPUTS = join(q.bin, 'claude-stand-in-inputs.jsonl'), LAUNCH = join(q.bin, 'claude-stand-in.jsonl')
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : []), up = (d = D) => q.running().split(',').includes(d)
/** Prompts that an agent got with this text in them; the sender's own prompt holds the command. */
const got = (token) => lines(INPUTS).filter((l) => l.includes(token) && !l.includes('run: ')).length
/** What in Orca's main process touched the distro since `t0`: the first calls, with where they come from. */
const who = (t0, n = 4) => { const c = lines(TRACE).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }).filter((c) => c.t >= t0 && !/loaded|exit/.test(c.k)); log(`CALLS that can reach a distro: ${c.length}`); for (const x of c.slice(0, n)) log(`  +${x.t - t0} ms ${x.k} ${x.a.slice(0, 260)}\n${x.s.split('\n').slice(0, 9).join('\n')}`) }
const list = (t) => log(`RUNNING ${t}: ${q.wsl('--list', '--running').replace(/\s+/g, ' ')}`)
async function watch(ms, d = D) { const t = Date.now(); let first = null, looks = 0; while (Date.now() - t < ms) { looks++; if (up(d)) first ??= Date.now() - t; await sleep(700) } return { started: first !== null, afterMs: first, looks } }
async function until(f, ms) { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return Date.now() - t; await sleep(700) } return null }
async function stop(d = D) { q.wsl('--terminate', d); const t = Date.now(); let since = t; while (Date.now() - t < 90000 && Date.now() - since < 22000) { if (up(d)) { since = Date.now(); log(`${d} runs again ${since - t} ms after the stop; stopped again`); q.wsl('--terminate', d) } await sleep(700) } if (up(d)) throw new Error(`SETUP: ${d} does not stay stopped`) }
const focus = () => q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[0];w.show();w.blur();w.focus();require('electron').app.emit('browser-window-focus',{},w);return w.id`).catch(String)
const open = (path) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p);if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(3000);const T=(g().unifiedTabsByWorktree[w.id]||[]).find(t=>t.contentType==='agent-session');if(T)g().activateTab?.(T.id);await zz(3000);return [w.path,T?.label,!!composer()]`, { p: path.replaceAll('\\', '/').toLowerCase() })
async function chat(path, prompt) {
  const r = await step('add ' + path, () => q.addProject(path, 'git'), 300); if (!r?.id) throw new Error('SETUP: no project ' + path); await q.openWorkspace(r.id)
  for (let i = 0; i < 4; i++) { const c = await step('new chat', () => q.newChat(prompt), 400); if (!/NOCARD|NOCHAT/.test(J(c))) break; await q.esc(); await sleep(4000) } await until(() => got(prompt) > 0, 60000)
  const t = await js(`return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).filter(t=>t.contentType==='agent-session').at(-1)`); log('chat tab ' + J(t)); if (!t || !got(prompt)) throw new Error('SETUP: no chat in ' + path); return { path, id: t.entityId ?? t.sessionId }
}
async function setup(name, { second = false, twin = false } = {}) {
  const id = name + Date.now().toString(36).slice(-4), W = `C:\\mh${id}\\app`; q.hold(D); log(q.guest(D, 'guest-811.sh', id, 'unused' + id, '', '').slice(0, 300)); if (second) { q.hold(E); log(q.guest(E, 'guest-811.sh', id, 'unused' + id, '', '').slice(0, 300)) }
  mkdirSync(W, { recursive: true }); q.sh('git', ['init', '-q', '-b', 'main', W]); q.sh('git', ['-C', W, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'])
  await step('start app', () => q.startApp(id, ENV)); await step('settings', q.basics); const to = await chat(`\\\\wsl.localhost\\${D}\\home\\u\\${id}\\cw`, `turn-1 receiver-${id}`), other = second ? await chat(`\\\\wsl.localhost\\${E}\\home\\u\\${id}\\cw`, `turn-1 second-${id}`) : null, from = await chat(W, `turn-1 sender-${id}`)
  const W2 = `C:\\mh${id}\\two`; let win = null; if (twin) { mkdirSync(W2, { recursive: true }); q.sh('git', ['init', '-q', '-b', 'main', W2]); q.sh('git', ['-C', W2, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base']); win = await chat(W2, `turn-1 third-${id}`); await open(W) }
  await sleep(4000); return { tag: id, to, other, from, win, n: 0 }
}
/** The sender's agent runs the real command, as an agent does. */
async function send(x, to = x.to) {
  const token = `qam-${x.tag}-${++x.n}`, before = lines(LAUNCH).length; await open(x.from.path); const said = await q.say(`run: node "${CLI}" orchestration send --to orca_session_id:${to.id} --subject ${token} --body ${token} --json`, 1500)
  await until(() => lines(LAUNCH).slice(before).some((l) => l.includes(token) && l.includes('"output"')), 90000); const l = lines(LAUNCH).slice(before).find((l) => l.includes(token) && l.includes('"output"')), out = l ? JSON.parse(l).output : null; log(`SENT ${token}: ${J(out, 2500)}${out ? '' : ' composer ' + J(said)}`)
  if (!out || /^failed/.test(out)) throw new Error('SETUP: the message was not sent: ' + String(out).slice(0, 600)); return { token, receipt: out }
}
/** Starts the distro the way a terminal does, and says when and how often the messages arrive. */
async function arrives(t, tokens, x) {
  q.hold(D); const noFocus = await until(() => tokens.every((k) => got(k) > 0), 100000); if (noFocus === null) log('focus ' + J(await focus())); const ms = noFocus ?? (await until(() => tokens.every((k) => got(k) > 0), 120000)); await sleep(45000); const n = tokens.map(got); await q.shot(t.replace(/\W+/g, '-'))
  verdict(t, n.every((c) => c === 1), { arrivals: n, afterMs: ms, beforeFocus: noFocus !== null })
}
const names = (receipt) => new RegExp(D).test(receipt) && /not running/.test(receipt)
async function held(t, x, m, ms = 60000) { const w = await watch(ms); list(`after ${t}`); await q.shot(t.replace(/\W+/g, '-')); verdict(t, !w.started && got(m.token) === 0, { ...w, arrivals: got(m.token) }); return !w.started }
async function quiet(t, t0) { const w = await watch(30000); if (w.started) { if (t0) who(t0); verdict(`${t}: control, nothing sent`, null, w); await stop() } else log(`CONTROL ${t}: stays stopped for 30 s with nothing sent`); list('before ' + t); return !w.started }
/** Orca is started with the distro stopped, so the receiving chat has no agent. */
const restart = async (x, calm = true) => { log(await q.quitApp()); await stop(); x.t0 = Date.now(); await step('start with the distro stopped', () => q.startApp(x.tag, ENV)); await open(x.from.path); if (calm) { const w = await watch(30000); if (w.started) { log('NOTE: running after the start of Orca, before any mail; stopped again'); who(x.t0); await stop() } } }

/** Mail joins a running Claude turn, so it waits as a card only behind a question. The question is answered after the distro stopped, which ends the turn. */
async function card4(name) {
  const x = await setup(name); await open(x.to.path); log('asks ' + J(await q.say('ask-question four', 4000), 200)); const m = await send(x); await open(x.to.path); await sleep(3000)
  const find = () => js(`const e=[...document.querySelectorAll('*')].filter(e=>e.getClientRects().length&&e.innerText?.includes(A.k)).at(-1);let p=e;for(let i=0;i<9&&p;i++){const b=[...p.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')||b.innerText.trim()).filter(Boolean);if(b.some(b=>/^(Send|Steer|Interrupt)/.test(b)))return {text:p.innerText.slice(0,300),buttons:b};p=p.parentElement}return {text:e?.innerText?.slice(0,200),buttons:[],card:!!document.querySelector('[data-native-chat-question-card]')}`, { k: m.token })
  log('card behind the question ' + J(await find())); await q.shot(name + '-card'); if (got(m.token)) { verdict('case 4: set-up', null, 'the message did not wait behind the question'); return [x, null] }
  await stop(); list('case 4, before the answer'); const n = q.agentLogAll().length, t0 = Date.now(); log('option ' + await q.click(q.rect(`[...document.querySelectorAll('[data-native-chat-question-card] [role=radio],[data-native-chat-question-card] button,[data-native-chat-question-card] label')].find(e=>e.getClientRects().length&&/Red/.test(e.innerText))`))); await sleep(1500)
  log('submit ' + await q.click(q.rect(`[...document.querySelectorAll('[data-native-chat-question-card] button')].find(b=>b.getClientRects().length&&/^(Submit|Send)/.test(b.innerText.trim()||b.getAttribute('aria-label')||''))`))); const done = await until(() => q.agentLogAll().slice(n).some((l) => /answered/.test(l)), 20000); await sleep(6000); log('agent since the answer ' + J(q.agentLogAll().slice(n))); who(t0, 3); log('card after the turn ' + J(await find()))
  if (done === null) { verdict('case 4: set-up', null, 'the question was not answered'); return [x, null] } return [x, m]
}
/** The sender's agent runs a command of the CLI; its answer, or the error. */
async function runs(x, token, args) {
  const before = lines(LAUNCH).length, hit = (l) => l.includes(token) && l.includes('"output"'); await open(x.from.path); const said = await q.say(`run: node "${CLI}" ${args}`, 1500); await until(() => lines(LAUNCH).slice(before).some(hit), 90000)
  const l = lines(LAUNCH).slice(before).find(hit), out = l ? JSON.parse(l).output : null; log(`AGENT ${args.slice(0, 200)}\n  -> ${J(out, 1800)}${out === null ? ' composer ' + J(said) : ''}`); if (out === null) throw new Error('SETUP: the agent did not run the command'); return out
}
const json = (out) => { try { return JSON.parse(out.slice(out.indexOf('{'))) } catch { return null } }, refusal = (out) => /^failed/.test(out) || json(out)?.ok === false
const agentSend = (x, to, token) => runs(x, token, `agent send orca_session_id:${to.id} ${token} --json`), word = (x) => `qam-${x.tag}-${++x.n}`
const mustStop = async (t) => { await stop(); list('before ' + t) }
const C = {
  'cases 1 and 2': async () => { const x = await setup('a'); await restart(x); await quiet('case 1', x.t0); const m = await send(x); await held('case 1: mail to an idle chat in a stopped distro, three repeats of the list', x, m, 110000); verdict("case 1: the sender's answer names the distro", names(m.receipt), m.receipt.slice(0, 600)); await arrives('case 2: the distro is started from a terminal', [m.token], x) },
  'case 2 with focus': async () => { const x = await setup('k'); await restart(x); const m = await send(x); if (!(await held('case 2 with focus: mail waits', x, m, 20000))) await stop(); q.hold(D); const t = Date.now(); log('focus ' + J(await focus())); const ms = await until(() => got(m.token) > 0, 90000); await sleep(45000); verdict('case 2 with focus: the distro is started, then Orca gets focus: arrives once', got(m.token) === 1, { arrivals: got(m.token), afterFocusMs: ms }) },
  'case 3': async () => { const x = await setup('b'); log('agents before the stop ' + q.sh('tasklist', ['/FI', 'IMAGENAME eq claude.exe', '/NH']).replace(/\s+/g, ' ')); await stop(); const alive = q.sh('tasklist', ['/FI', 'IMAGENAME eq claude.exe', '/NH']).split('claude.exe').length - 1; log('agents after the stop ' + alive); await quiet('case 3'); const m = await send(x); await held(`case 3: mail to a chat whose agent still runs on Windows (${alive} agents)`, x, m); await arrives('case 3: then the distro is started', [m.token], x) },
  'case 4': async () => {
    const [x, m] = await card4('c'); if (!m) return; const ok = await held('case 4: the card waits after the turn, the distro stopped', x, m, 45000); if (!ok) await stop()
    const c = await q.click(q.rect(`(()=>{let e=[...document.querySelectorAll('*')].filter(e=>e.getClientRects().length&&e.innerText?.includes(${JSON.stringify(m.token)})).at(-1);for(let i=0;i<9&&e;i++){const b=[...e.querySelectorAll('button')].find(b=>/^(Send|Steer|Interrupt)/.test(b.getAttribute('aria-label')||b.innerText.trim()));if(b)return b;e=e.parentElement}return null})()`)), ran = await until(() => up(), 60000), ms = await until(() => got(m.token) > 0, 60000); await sleep(45000); await q.shot('case-4-sent'); verdict('case 4: a click on Send now starts the distro and sends it once', /clicked/.test(c) ? ran !== null && got(m.token) === 1 : null, { click: c, startedAfterMs: ran, arrivedAfterMs: ms, arrivals: got(m.token) }); if (ran === null) await arrives('case 4: after that click the distro is started from outside', [m.token], x)
  },
  'case 4 without the click': async () => { const [x, m] = await card4('h'); if (!m) return; if (!(await held('case 4 without the click: waits after the turn, the distro stopped', x, m, 45000))) await stop(); await arrives('case 4 without the click: then the distro is started', [m.token], x) },
  'case 5': async () => { const x = await setup('d'); await restart(x); const m = await send(x); log(await q.quitApp()); await stop(); list('before case 5'); await step('start with mail waiting', () => q.startApp(x.tag, ENV)); await held('case 5: Orca opens while mail waits, the distro stopped', x, m, 120000); if (up()) await stop(); await arrives('case 5: then the distro is started', [m.token], x) },
  'case 6': async () => {
    const x = await setup('e'); log('setting ' + J(await js(`await g().updateSettings({nativeChatResumeWorkOnRestart:true});await zz(1500);return g().settings.nativeChatResumeWorkOnRestart`))); await open(x.to.path); await q.say('slow six', 3000); log(await q.quitApp()); await stop(); list('before case 6'); const n = lines(INPUTS).length, from = q.agentLogAll().length; await step('start after the cut turn', () => q.startApp(x.tag, ENV))
    const w = await watch(120000); list('after case 6'); const page = await js(`return [...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&/resume|continue/i.test(b.innerText+(b.getAttribute('aria-label')||''))).map(b=>b.innerText.trim()||b.getAttribute('aria-label'))`); await q.shot('case-6'); log('agent since ' + J(q.agentLogAll().slice(from))); verdict('case 6: automatic resume leaves the distro stopped', !w.started && lines(INPUTS).length === n, { ...w, prompts: lines(INPUTS).length - n }); verdict('case 6: the offer to resume is there', w.started ? null : page.some((b) => /^Resume/i.test(b)), page)
    if (w.started) return; const c = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^Resume/i.test(b.innerText.trim()||b.getAttribute('aria-label')||''))`)), ran = await until(() => up(), 60000); await until(() => lines(INPUTS).length > n, 60000); await sleep(20000); await q.shot('case-6-clicked'); verdict('case 6: a click on Resume continues the chat', /clicked/.test(c) ? ran !== null && lines(INPUTS).length === n + 1 : null, { click: c, startedAfterMs: ran, prompts: lines(INPUTS).slice(n).map((l) => l.slice(0, 300)) })
  },
  'case 7': async () => { const x = await setup('f'); await restart(x); await quiet('case 7', x.t0); const a = await send(x); for (const wait of [300, 4000]) { q.wsl('-d', D, '--', 'true'); await focus(); await sleep(wait); await stop(); log(`short start of ${wait} ms, arrivals ${got(a.token)}`); list('case 7, short start') } const b = await send(x), w = await watch(60000); verdict('case 7: after two short starts the distro stays stopped', !w.started, { ...w, arrivals: [got(a.token), got(b.token)] }); if (w.started) await stop(); await arrives('case 7: started for good, nothing lost or twice', [a.token, b.token], x) },
  'case 8': async () => { const x = await setup('g', { second: true, twin: true }); await stop(); await quiet('case 8'); const b = await send(x, x.other), ms1 = await until(() => got(b.token) > 0, 60000), c = await send(x, x.win), ms2 = await until(() => got(c.token) > 0, 60000), w = await watch(45000); list('after case 8'); verdict('case 8: a chat in a second, running distro gets its mail at once', got(b.token) === 1, { afterMs: ms1, arrivals: got(b.token) }); verdict('case 8: a chat on C: gets its mail at once', got(c.token) === 1, { afterMs: ms2, arrivals: got(c.token) }); verdict('case 8: the stopped distro stays stopped', !w.started, w) },
  'send 1 and 2': async () => {
    const x = await setup('p'); await mustStop('send 1'); const a = word(x), out = await agentSend(x, x.to, a), w = await watch(45000); list('after send 1'); verdict('send 1: agent send to a chat in the stopped distro is refused and says why', refusal(out) && names(out), out.slice(0, 600)); verdict('send 1: the distro stays stopped, nothing arrives', !w.started && got(a) === 0, { ...w, arrivals: got(a) }); if (w.started) await stop()
    q.hold(D); const b = word(x), o2 = await agentSend(x, x.to, b), ms = await until(() => got(b) > 0, 60000); await sleep(30000); verdict('send 2: the distro was just started, the same command works at once', !refusal(o2) && got(b) === 1, { arrivals: got(b), afterMs: ms, answer: o2.slice(0, 400) }); verdict('send 2: the refused message never arrives', got(a) === 0, { arrivals: got(a) })
  },
  'send 3': async () => {
    const x = await setup('r'), token = word(x), run = json(await runs(x, 'objective', `orchestration run-create --objective objective-${x.tag} --json`))?.result?.run?.id, task = json(await runs(x, token, `orchestration task-create --spec ${token} ${run ? '--run ' + run : ''} --json`))?.result?.task?.id; if (!task) throw new Error('SETUP: no Task'); await mustStop('send 3')
    const go = () => runs(x, task, `orchestration dispatch --task ${task} --to orca_session_id:${x.to.id} --inject --json`), state = async () => /"status":\s*"(\w+)"/.exec((await runs(x, task, `orchestration task-list ${run ? '--run ' + run : ''} --json`)).split(task)[1] ?? '')?.[1]
    const o1 = await go(), w = await watch(45000); list('after send 3'); const s1 = await state(); verdict('send 3: dispatch --inject to the stopped distro is refused and says why', refusal(o1) && names(o1), o1.slice(0, 600)); verdict('send 3: the distro stays stopped, the Task is still ready', !w.started && got(token) === 0 && s1 === 'ready', { ...w, task: s1, arrivals: got(token) }); if (w.started) await stop()
    q.hold(D); const o2 = await go(), ms = await until(() => got(token) > 0, 90000); await sleep(30000); verdict('send 3: after the start the same Task is handed over once', !refusal(o2) && got(token) === 1, { arrivals: got(token), afterMs: ms, task: await state(), answer: o2.slice(0, 400) })
  },
  'send 4': async () => {
    const x = await setup('s'), token = word(x); await open(x.from.path); await js(`const t=(g().tabsByWorktree[g().activeWorktreeId]||[])[0];if(t)g().setActiveTab?.(t.id);await zz(3000);return 1`); const screen = () => js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('\\n')`)
    if (!await screen()) log('terminal tab in front ' + await q.click(q.rect(`[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/pwsh|PowerShell|Terminal/i.test(e.innerText))`))); await until(async () => />\s*$/.test(String(await screen()).trim()), 30000); await mustStop('send 4')
    await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`); await q.type(`node "${CLI}" agent send orca_session_id:${x.to.id} ${token} --json`); const k = await q.win(); await k.press('Enter', 13); k.close()
    const ran = await until(() => up(), 60000), ms = await until(() => got(token) > 0, 90000); await sleep(30000); const seen = String(await screen()).replace(/\s+/g, ' ').slice(-900); await q.shot('send-4'); list('after send 4'); log('TERMINAL ' + seen); verdict('send 4: a person in a normal terminal: the distro starts and the message arrives once', seen.includes(token) || seen.includes('agent send') ? ran !== null && got(token) === 1 : null, { startedAfterMs: ran, arrivedAfterMs: ms, arrivals: got(token) })
  },
  'send 5': async () => {
    const x = await setup('t', { twin: true }), a = word(x), b = word(x), run = json(await runs(x, 'objective', `orchestration run-create --objective objective-${x.tag} --json`))?.result?.run?.id, task = json(await runs(x, b, `orchestration task-create --spec ${b} ${run ? '--run ' + run : ''} --json`))?.result?.task?.id; await mustStop('send 5')
    const o1 = await agentSend(x, x.win, a), m1 = await until(() => got(a) > 0, 60000); await sleep(8000); verdict('send 5: agent send to a chat on C: works with the distro stopped', !refusal(o1) && got(a) === 1, { arrivals: got(a), afterMs: m1, answer: o1.slice(0, 300) })
    const o2 = task ? await runs(x, task, `orchestration dispatch --task ${task} --to orca_session_id:${x.win.id} --inject --json`) : '', m2 = await until(() => got(b) > 0, 60000), w = await watch(20000); list('after send 5'); verdict('send 5: dispatch --inject to a chat on C: works with the distro stopped', task ? !refusal(o2) && got(b) === 1 : null, { arrivals: got(b), afterMs: m2, answer: o2.slice(0, 300) }); verdict('send 5: the distro stays stopped', !w.started, w)
  },
  'case 9': async () => {
    const x = await setup('i'); await restart(x); const m = await send(x); if (!(await held('case 9: mail waits', x, m, 30000))) await stop()
    // Nothing touches Orca from here on: no click, no focus, no screenshot.
    const t = Date.now(); q.hold(D); const ms = await until(() => got(m.token) > 0, 180000), at = Date.now() - t; await sleep(45000); list('case 9')
    verdict('case 9: the distro is started outside Orca, no click and no focus: arrives once in about a minute', got(m.token) === 1 && at < 75000, { arrivals: got(m.token), afterMs: ms === null ? 'not in 180 s' : at }); if (ms === null) { log('focus ' + J(await focus())); await until(() => got(m.token) > 0, 60000); log(`case 9, after focus: arrivals ${got(m.token)}`) }
  },
  'case 10': async () => {
    const x = await setup('j'); log(await q.quitApp()); await step('start with the distro running', () => q.startApp(x.tag, ENV)); await open(x.from.path); await sleep(25000)
    // From the send on, `wsl --list --running` ends with an error, until 3 s after the first one that did.
    log('patch ' + J(await q.mainJs(`const P=require('child_process').ChildProcess.prototype,real=P.spawn;globalThis.qaList={on:true,failed:[],passed:0};P.spawn=function(o){const a=(o.args||[]).join(' '),L=globalThis.qaList;if(/--list/.test(a)&&/--running/.test(a)){if(L.on&&(!L.failed.length||Date.now()-L.failed[0]<3000)){L.failed.push(Date.now());o={...o,file:(process.env.SystemRoot||'C:/Windows')+'/System32/where.exe',args:['where.exe','qa-no-such-file']}}else L.passed++}return real.call(this,o)};return 'on'`)))
    const t = Date.now(), m = await send(x), ms = await until(() => got(m.token) > 0, 180000); await sleep(45000); const L = await q.mainJs('return globalThis.qaList')
    verdict('case 10: the list of running distros fails once as mail arrives, the distro runs: arrives once', L?.failed?.length ? got(m.token) === 1 : null, { arrivals: got(m.token), afterMs: ms, failedLists: L?.failed?.map((f) => f - t), laterLists: L?.passed, receipt: m.receipt.slice(0, 400) })
  }
}
export async function run(...want) {
  app(); log('stand-in agent ' + q.buildAgent()); if (!existsSync(CLI)) log('build the command: ' + q.sh('cmd', ['/c', `cd /d ${q.root} && pnpm run build:cli`], 900000).slice(-500)); if (!existsSync(CLI)) throw new Error('SETUP: no built command')
  await cases(...want.map((n) => [n, C[n]]))
}
