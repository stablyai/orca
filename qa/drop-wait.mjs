// #95954: how long each call of a move to the host takes to connect, which "may have stopped" notes are raised, and a stop of the distro during the wait after the pause
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { answers, terminal } from './bridge-drop.mjs'
import { openDialog, verdict } from './mv.mjs'
import { moveRecords, presence } from './released.mjs'
import { paths } from './settle.mjs'
import * as N from './no-node.mjs'
const { step, log, js, sleep } = q, { D, J, root } = N, up = () => q.running().split(',').includes(D), iso = (x) => new Date(x).toISOString().slice(11, 23)
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)] } catch { return [] } }) : [])
const note = (o) => `(globalThis.__qn??=((f)=>(o)=>{try{f.appendFileSync(process.env.QA_NOTES,JSON.stringify({t:Date.now(),pid:process.pid,...o})+"\\n")}catch{}})(process.getBuiltinModule("node:fs")))(${o});`
const PATCHES = [
  ['call', /async function sendRemoteRuntimeRequestOnOwnSocket(\$\d+)?\([^{]*?\) \{/g, `{k:"call",method,id:arguments[0]?.endpoint,limit:timeoutMs}`],
  ['open', /function onOpen\(\) \{(?=\s*stopLiveness = startRemoteRuntimeRequestSocketLiveness)/g, `{k:"open",method:typeof method==="string"?method:null}`],
  ['finish', /const finish = \(result\) => \{\s*if \(settled\) \{?\s*return;?\s*\}?\s*settled = true;/g, `{k:"finish",method:typeof method==="string"?method:null,ok:result.ok,error:result.ok?undefined:String(result.error?.message).slice(0,300)}`],
  ['note', /function noteWslDistroMayHaveStopped(\$\d+)?\(distro, options = \{\}\) \{/g, `{k:"note",options,s:new Error().stack.split("\\n").slice(2,9).map((l)=>l.trim().replace(/\\(.*[\\\\/]/,"(")).join(" < ")}`],
  ['bridge', /function noteWslOrcadBridgeKilledUnasked(\$\d+)?\(channel, distro\) \{/g, `{k:"bridge-open"}`, (n) => `const __b=Date.now();channel.once("exit",(code)=>${n.replace(/;$/, '')});`, `{k:"bridge-exit",code,ran:Date.now()-__b}`],
  ['pause', /async function pauseWslMoveScope(\$\d+)?\([^{]*?\) \{/g, `{k:"pause"}`], ['reset', /async function resetWslMoveToZero(\$\d+)?\([^{]*?\) \{/g, `{k:"reset"}`]
]
function patch() {
  const dir = join(q.root, 'out/main'), hits = {}, add = (n, c) => { hits[n] = (hits[n] ?? 0) + c }
  for (const x of readdirSync(dir, { recursive: true }).filter((n) => /\.(js|cjs|mjs)$/.test(n))) {
    const f = join(dir, x), s0 = readFileSync(f, 'utf8'); let s = s0
    for (const [n, re, o, wrap, o2] of PATCHES) { add(n, (s.match(re) ?? []).length); s = s.replace(re, (m) => m + note(o) + (wrap ? wrap(note(o2)) : '') + (n === 'call' ? `if(method==="repo.list"){const __a=[...arguments];globalThis.__again=()=>${m.match(/function ([\w$]+)/)[1]}(...__a)}` : n === 'bridge' ? '(globalThis.__ch??=new Set()).add(channel);channel.once("exit",()=>globalThis.__ch.delete(channel));' : '')) }
    s = s.replace(/async function waitOutWslStopWindow(\$\d+)?\(distro\) \{/g, (m) => { add('wait', 1); return `${m}${note('{k:"wait"}')}const __w=Date.now();try{return await __waitOut0(distro)}finally{${note('{k:"wait-end",ms:Date.now()-__w}')}}}\nasync function __waitOut0(distro) {` })
    if (s !== s0) writeFileSync(f, s)
  }
  log('PATCHED ' + J(hits)); for (const n of ['call', 'open', 'finish', 'note', 'bridge', 'pause']) if (!hits[n]) throw new Error('SETUP: nothing to patch for ' + n)
}
const buffer = () => js(`const m=window.__paneManagers?.get(g().activeTabId);const b=(m?.getActivePane?.()??m?.getPanes?.()[0])?.terminal?.buffer.active;if(!b)return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('\\n');const o=[];for(let i=0;i<b.length;i++)o.push(b.getLine(i).translateToString(true));return o.join('\\n')`)
const line = async (s) => { await q.type(s); await sleep(400); const k = await q.win(); await k.press('Enter', 13); k.close(); await sleep(2000) }
const tabs = () => js(`const id=g().activeWorktreeId;return (g().tabsByWorktree[id]||[]).map(t=>({id:t.id,ptys:(g().ptyIdsByTabId[t.id]||[]).length}))`), show = (id) => js(`g().setActiveView('terminal');g().setActiveTab?.(A.id);await zz(4000);return 1`, { id })
/** which of the three typed marks the terminals of the open project show */
async function kept() { const found = {}; for (const t of await tabs()) { await show(t.id); const s = String(await buffer()); for (const m of s.match(/KEPT-\d-49/g) ?? []) found[m] = (found[m] ?? 0) + 1 } return found }
/** the bridge from start to end, in the order it was written */
function report(name, all, from, to) {
  const x = all.filter((o) => o.t >= from && o.t <= to), rel = (t) => `+${((t - from) / 1000).toFixed(3)} s`, pause = x.find((o) => o.k === 'pause')?.t ?? null, calls = []; let live = 0
  for (const o of all.filter((o) => o.t < from)) live += o.k === 'bridge-open' ? 1 : o.k === 'bridge-exit' ? -1 : 0
  log(`bridges open at the start ${live}`); const open = []
  for (const o of x) {
    if (o.k === 'bridge-open') live++; if (o.k === 'bridge-exit') live--
    if (o.k === 'call') { const c = { method: o.method, start: o.t, live, limit: o.limit }; calls.push(c); open.push(c) }
    if (o.k === 'open') { const c = open.find((c) => c.method === o.method && !c.open); if (c) c.open = o.t }
    if (o.k === 'finish') { const i = open.findIndex((c) => c.method === o.method); if (i >= 0) { open[i].end = o.t; open[i].error = o.error; open.splice(i, 1) } }
    log(`${rel(o.t)} [${live}] ${o.k} ${o.method ?? ''} ${o.code !== undefined ? `code ${o.code} after ${o.ran} ms` : ''}${o.ms !== undefined ? `${o.ms} ms` : ''}${o.error ?? ''}${o.k === 'note' ? J(o.options) + ' ' + o.s.slice(0, 500) : ''}`)
  }
  log(`CALLS ${name}\n` + calls.map((c) => `${rel(c.start)} ${pause && c.start > pause ? 'after pause ' : 'before pause'} ${c.method}: connect ${c.open ? c.open - c.start : '-'} ms, all ${c.end ? c.end - c.start : '-'} ms, other bridges open ${c.live}${c.error ? ' ERROR ' + c.error : ''}`).join('\n'))
  const notes = x.filter((o) => o.k === 'note'), codes = {}; for (const o of x.filter((o) => o.k === 'bridge-exit')) codes[o.code] = (codes[o.code] ?? 0) + 1
  const o = { notesBeforePause: notes.filter((n) => !pause || n.t < pause).length, notesAfterPause: notes.filter((n) => pause && n.t >= pause).length, calls: calls.length, slowConnects: calls.filter((c) => c.open && c.open - c.start > 3000).map((c) => [c.method, c.open - c.start]), failed: calls.filter((c) => c.error).map((c) => [c.method, c.error]), waits: x.filter((o) => o.k === 'wait-end').map((o) => o.ms), bridgeExitCodes: codes, movedInMs: null }; log(`SUMMARY ${name} ${J(o)}`); return o
}
/** single calls while no other bridge to the host is open: Orca's own connections are closed from Orca's side first */
async function single(name, tag, w) {
  const file = join(q.out, `notes-${tag}.jsonl`), env = { QA_NOTES: file }; await N.prepare(tag, w); patch(); await N.again('start with notes', tag, { ...N.OFF, ...env }); log('host ' + J(await q.addHost(D), 400)); await sleep(5000)
  await openDialog(); const k = await q.win(); await k.press('Escape', 27); k.close(); await sleep(8000); const got = []
  for (let i = 0; i < 20; i++) { const t = Date.now(), a = await q.mainJs(`const s=globalThis.__ch;if(!globalThis.__again)return {error:'no call was seen'};for(const c of [...s])c.close();const t=Date.now();while(s.size&&Date.now()-t<2000)await new Promise(r=>setTimeout(r,3));const open=s.size,c=Date.now();const r=await globalThis.__again().then(()=>'ok',e=>String(e.message));return {pid:process.pid,open,closedIn:c-t,ms:Date.now()-c,r}`).catch(String); await sleep(4000); const x = lines(file).filter((o) => o.t >= t && o.t < t + 3900), call = x.findIndex((o) => o.k === 'call'); let live = a.open ?? 0, last = false; for (const o of x.slice(Math.max(0, call))) { if (o.k === 'bridge-open') live++; if (o.k === 'bridge-exit') { live--; if (live === 0) last = true } }
    const notes = x.filter((o) => o.k === 'note'); got.push({ ...a, last, notes: notes.length }); log(`single call ${i + 1}: ${J({ ...a, wasLastOpenBridge: last, exits: x.filter((o) => o.k === 'bridge-exit').map((o) => o.code), notes: notes.map((n) => n.s.slice(0, 160)) }, 900)}`) }
  const good = got.filter((g) => g.r === 'ok' && g.open === 0 && g.last), noted = good.filter((g) => g.notes).length; log(`SUMMARY single ${J({ calls: got.length, withNoOtherBridge: good.length, raisedANote: noted })}`); verdict(`${name}: normal calls that end the last open bridge raise no note`, good.length >= 5 ? noted === 0 : null, { good: good.length, noted }); await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
}
/** two calls in a row: the first ends the last open bridge, the second starts 0 to 0.5 s after that end */
async function pairs(name, tag, w) {
  const file = join(q.out, `notes-${tag}.jsonl`), env = { QA_NOTES: file }; await N.prepare(tag, w); patch(); await N.again('start with notes', tag, { ...N.OFF, ...env }); log('host ' + J(await q.addHost(D), 400)); await sleep(5000)
  await openDialog(); const k = await q.win(); await k.press('Escape', 27); k.close(); await sleep(8000); const rows = []
  for (let i = 0; i < 24; i++) {
    const gap = [0, 100, 250, 500][i % 4], t = Date.now(), a = await q.mainJs(`const s=globalThis.__ch,z=ms=>new Promise(r=>setTimeout(r,ms)),until=async()=>{const t=Date.now();while(s.size&&Date.now()-t<2000)await z(2);return s.size};if(!globalThis.__again)return {error:'no call was seen'};for(const c of [...s])c.close();const open=await until();const r1=await globalThis.__again().then(()=>'ok',e=>String(e.message));const left=await until(),end=Date.now();if(${gap})await z(${gap});const others=s.size,c=Date.now();const r2=await globalThis.__again().then(()=>'ok',e=>String(e.message));return {open,r1,left,end,others,second:c,all:Date.now()-c,r2}`).catch((e) => ({ error: String(e) })); await sleep(9000)
    const x = lines(file).filter((o) => o.t >= t && o.t < t + 60000), opened = x.find((o) => o.k === 'open' && o.t >= a.second), notes = x.filter((o) => o.k === 'note' && o.t <= a.end + 100), row = { gapMs: a.second - a.end, connectMs: opened ? opened.t - a.second : null, allMs: a.all, noted: notes.length > 0, firstWasLast: a.open === 0 && a.left === 0, othersAtSecond: a.others, r1: a.r1, r2: a.r2, error: a.error, by: notes.map((n) => n.s.slice(0, 120)) }; rows.push(row); log(`pair ${i + 1} ${J(row, 900)}`)
  }
  const good = rows.filter((r) => r.firstWasLast && r.r1 === 'ok'), slow = good.filter((r) => (r.connectMs ?? r.allMs) > 3000); log(`SUMMARY pairs ${J({ pairs: rows.length, usable: good.length, noted: good.filter((r) => r.noted).length, slow: slow.length, connect: good.map((r) => [r.gapMs, r.connectMs, r.noted]) })}`); verdict(`${name}: the call after the last bridge's end connects without the 5 s wait`, good.length >= 8 ? !slow.length : null, { usable: good.length, slow: slow.length }); await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
}
async function one(name, tag, w) {
  if (name === 'pairs') return pairs(name, tag, w)
  if (name === 'single') return single(name, tag, w)
  const auto = name.includes('auto'), stop = name.includes('stop'), file = join(q.out, `notes-${tag}.jsonl`), all = () => lines(file), [P, L] = paths(w), env = { QA_NOTES: file }
  await N.prepare(tag, w); patch(); await N.again('start with notes', tag, { ...N.OFF, ...env }); log('host ' + J(await q.addHost(D), 400)); await sleep(5000)
  if (auto) { await N.again('start, Orca moves by itself', tag, { ...N.AUTO, ...env, QA_PRELOAD: join(q.here, 'present.cjs') }); log('user there ' + J(await presence(true))) }
  await openIt(P); await terminal(); while ((await tabs()).length < 3) { await js(`g().createTab(g().activeWorktreeId);await zz(6000);return 1`); await terminal() }
  let i = 0; for (const t of await tabs()) { await show(t.id); await terminal(); await line(`echo KEPT-${++i}-$((7*7))`) } log('tabs ' + J(await tabs()) + ', marks ' + J(await kept())); await sleep(25000)
  const t0 = Date.now(); let res = null, woke = null, stopped = null
  if (stop) {
    const go = q.moveAll(D).then((r) => { res = r }).catch((e) => { res = String(e) })
    while (Date.now() - t0 < 240000 && !stopped && !res) { const x = all().filter((o) => o.t > t0), p = x.find((o) => o.k === 'pause'), n = p && x.find((o) => o.k === 'note' && o.t > p.t); if (n && !x.some((o) => o.k === 'call' && o.t > n.t) && Date.now() - n.t > 1500) { const c = Date.now(); log(`STOP ${iso(c)}, ${c - n.t} ms after the first paused terminal's note, no call to the host since: ${q.wsl('--terminate', D)}`); stopped = Date.now() } else await sleep(60) }
    if (!stopped) { report(name, all(), t0, Date.now()); verdict(`${name}: the distro was stopped during the wait`, null, J(res)) ; return }
    let gone = null, last = ''; while (Date.now() - stopped < 180000) { const r = up(); if (!r) gone ??= Date.now() - stopped; if (r && gone !== null && woke === null) { woke = Date.now() - stopped; log(`RUNNING AGAIN ${woke} ms after the stop`) } const s = `${r} ${J(res, 900)}`; if (s !== last) { last = s; log(`+${Date.now() - stopped} ms ${s}`) } await sleep(700) }
    report(name, all(), t0, Date.now()); await Promise.race([go, sleep(1000)]); log(`MOVE ${J(res, 2500)}\nmove records ${moveRecords(tag)}`); await q.shot(name + '-stopped')
    verdict(`${name}: the distro doesn't start again in 3 minutes`, gone === null ? null : woke === null, { gone, woke }); const local = await N.local(P), host = await N.onHost(L); verdict(`${name}: the project is still there, in one place`, local !== host, { local, host })
    q.hold(D); log('the user starts the distro'); await sleep(8000); await openIt(local ? P : L); await terminal(); await sleep(8000); const m = await kept(); await q.shot(name + '-after'); verdict(`${name}: the history of the three terminals is there`, Object.keys(m).length === 3, m); const a = await answers().catch(String); verdict(`${name}: a terminal answers after the start`, !!a && !/ERR|Error/.test(String(a)), J(a))
  } else {
    if (auto) { log('user away ' + J(await presence(false))); while (Date.now() - t0 < 720000 && !await N.onHost(L).catch(() => false)) await sleep(1000) } else res = await q.moveAll(D)
    const end = Date.now(); await sleep(4000); log(`MOVE after ${end - t0} ms ${J(res, 2500)}\nmove records ${moveRecords(tag)}\n${N.states(tag)}`); const x = all(), pause = x.findLast((o) => o.k === 'pause' && o.t > t0); log(`from the pause to the end ${pause ? end - pause.t : 'no pause seen'} ms (the time by hand includes the script's own waits)`)
    const r = report(name, x, t0, end); const on = await N.onHost(L); verdict(`${name}: the project moved`, on, { ms: end - t0 }); verdict(`${name}: every bridge that was not killed ended with 0`, Object.keys(r.bridgeExitCodes).length ? Object.keys(r.bridgeExitCodes).every((c) => c === '0') : null, r.bridgeExitCodes)
    verdict(`${name}: no note before the pause`, r.notesBeforePause === 0, r); if (on) { await openIt(L); await terminal(); await sleep(6000); verdict(`${name}: the history of the three terminals is there`, Object.keys(await kept()).length === 3, J(await kept())) }
  }
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
}
export async function run(...names) { app(); let i = 0; for (const n of names) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n}`); try { await one(n, 'dw' + id, 'd' + id) } catch (e) { verdict(n, null, String(e.stack).slice(0, 900)); await q.shot('threw-' + n).catch(() => '') } } }
