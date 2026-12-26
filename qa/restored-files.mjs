// #83368: two files of a project on the WSL host open, one with unsaved text; Orca ended and started again: does each file show its content, when, and what does the log say meanwhile. No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { hostProject, hostButton, ready, bridges, end } from './bridge-drop.mjs'
import { byDialog } from './who-gets-stuck.mjs'
import { cpSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 900) => JSON.stringify(x)?.slice(0, n), WORD = 'UNSAVED-TEXT '
const V = `[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`
export const look = () => js(`return {tab:g().activeFileId?decodeURIComponent(g().activeFileId).split('/').pop():null,text:${V}?.innerText?.replace(/\\u00a0/g,' ')??null,readOnlyText:[...document.querySelectorAll('pre')].filter(e=>e.offsetParent&&/UNSAVED-TEXT|content of/.test(e.innerText)).map(e=>e.innerText)[0]??null,loading:[...document.querySelectorAll('div,span')].filter(e=>e.offsetParent&&!e.children.length&&/^Loading/.test(e.innerText)).map(e=>e.innerText)}`).catch((e) => ({ error: String(e) }))
export const appLog = (tag) => { const f = readdirSync(q.out).filter((f) => f.startsWith(`app-${tag}-`)).sort().at(-1); return readFileSync(join(q.out, f), 'utf8') }, pairing = (tag) => (appLog(tag).match(/Runtime environment pairing changed/g) ?? []).length
export const drafts = () => js(`return Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).split('/').pop(),v])`)
const openFile = (p, n) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);await g().openFile({filePath:A.p+'/'+A.n,relativePath:A.n,worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(5000);return (g().openFiles||[]).map(f=>[f.filePath.split('/').pop(),f.isDirty])`, { p, n })
export const tab = (n) => q.click(q.rect(`[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&e.innerText.trim().split('\\n')[0].startsWith(${JSON.stringify(n)}))`))
const WANT = { 'dirty.txt': WORD.trim(), 'clean.txt': 'content of clean' }
/** ms until the file on screen shows its text, or null */
export async function until(tag, n, ms) { const t = Date.now(), p0 = pairing(tag); let last = null; let ro = null; while (Date.now() - t < ms) { last = await look(); if (last.readOnlyText) ro ??= [Date.now() - t, last.readOnlyText]; if (last.text?.includes(WANT[n])) return { ms: Date.now() - t, readOnlyBefore: ro, pairingLines: pairing(tag) - p0 }; await sleep(250) } return { ms: null, last, pairingLines: pairing(tag) - p0 } }
const up = () => q.running().split(',').includes('qarun')
const screenSays = () => js(`const e=document.querySelector('pre')?.closest('.h-full')??null;return {readOnly:[...document.querySelectorAll('pre')].filter(e=>e.offsetParent).map(e=>{const r=e.getBoundingClientRect();return [e.innerText,[r.x,r.y,r.width,r.height].map(Math.round)]}),editor:${V}?.innerText??null,says:(document.body.innerText.match(/[^\\n]*(Unable to load|stopped|not running|can.t (load|reach)|Couldn.t|Loading\\.\\.\\.)[^\\n]*/gi)||[]).slice(0,8),buttons:[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/^(Start|Retry|Connect|Try again)/.test(b.innerText.trim())).map(b=>{const r=b.getBoundingClientRect();return [b.innerText.trim(),Math.round(r.x),Math.round(r.y)]}),dialogs:[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))}`)
/** the distro is stopped before the start: nothing may start it, the tab says why, the text is there; Start opens the editor. Then Quit with the file unreadable; the question gets Cancel */
async function stopped(tag, id) {
  for (let i = 1; i <= 3; i++) {
    await tab('dirty.txt'); await sleep(8000); await q.killApp(); await sleep(3000); let since = Date.now(); q.wsl('--terminate', 'qarun'); for (const t = Date.now(); Date.now() - t < 120000 && Date.now() - since < 20000; await sleep(500)) if (up()) { since = Date.now(); q.wsl('--terminate', 'qarun') } if (up()) { log(`SETUP: stopped ${i}, the distro does not stay stopped`); return }
    await step(`start ${i}, distro stopped`, () => q.startApp(tag, OFF)); let ran = null; const t0 = Date.now(); while (Date.now() - t0 < 45000) { if (up()) { ran = Date.now() - t0; break } await sleep(500) } await js(`g().setActiveView('terminal');g().setActiveWorktree(A.id);await zz(1500);return 1`, { id }); const c = await tab('dirty.txt'); for (const t = Date.now(); Date.now() - t < 15000 && ran === null; await sleep(500)) if (up()) ran = `${Date.now() - t0}, after its tab was clicked`; const s = await screenSays(); await q.shot(`stopped-${i}`)
    log(`RESULT stopped ${i}: distro started by itself ${ran === null ? 'no, 60 s' : ran}; ${short([c, s], 2200)}; unsaved text kept ${(await drafts()).some(([k, v]) => k === 'dirty.txt' && v.includes(WORD.trim()))}; pairing lines ${pairing(tag)}`)
    if (i === 3) { await q.mainJs(`setTimeout(()=>require('electron').app.quit(),200);return 1`); await sleep(7000); const d = await screenSays(); await q.shot('quit-question'); log(`RESULT quit while the file can't be loaded: ${short(d, 2200)}`); log('Cancel ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^Cancel$/.test(b.innerText.trim()))`))); await sleep(3000); log('after Cancel ' + short(await screenSays(), 1500)) }
    const click = await q.click(q.rect(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/^Start( |$)/.test(b.innerText.trim())).sort((a,b)=>Math.abs(a.getBoundingClientRect().x-500)-Math.abs(b.getBoundingClientRect().x-500))[0]`)), a = await until(tag, 'dirty.txt', 120000); await q.shot(`stopped-${i}-after-start`); await tab('clean.txt'); const b = await until(tag, 'clean.txt', 30000); log(`RESULT stopped ${i}, Start: ${click}; unsaved file ${short(a)}, other file ${short(b)}; pairing lines ${pairing(tag)}`); if (!up()) { q.hold('qarun'); await sleep(20000) }
  }
}
/** test-only build: every answer waits 45 s until the window is told otherwise. Meanwhile the host's Orca server is ended and comes back as a new run */
async function newRun(tag, id) {
  const reads = () => js(`return window.__qaReads??null`).catch(() => null), hosts = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.state).join()`).catch(String), all = []
  const runId = () => js(`const r=await Promise.race([window.api.runtimeEnvironments.call({selector:'wsl:qarun',method:'automation.list',params:{}}),zz(4000)]);return r?._meta?.runtimeId??null`).catch(() => null); let i = 0
  for (const how of ['nothing', 'server', 'server', 'server', 'stop', 'stop']) {
    i++; const first = i % 2 ? 'dirty.txt' : 'clean.txt', second = i % 2 ? 'clean.txt' : 'dirty.txt'; await js(`window.__qaReadDelayMs=0;return 1`); await tab(first); await sleep(12000); await q.killApp(); await sleep(4000); q.hold('qarun'); await step(`new run start ${i}, ${how}`, () => q.startApp(tag, OFF)); const t0 = Date.now()
    let r; while (Date.now() - t0 < 90000) { r = await reads(); if (r?.some((x) => x[2] === 'answered' && x[1].endsWith(first))) break; await sleep(200) } const at = r?.find((x) => x[2] === 'answered' && x[1].endsWith(first))?.[0]; if (!at) { log(`RESULT new run ${i}: SETUP, no read of ${first} seen, ${short(r)}`); await q.shot(`newrun-${i}-no-read`); continue }
    const wasReady = await ready(15), id0 = await runId(), l0 = await look(); await q.shot(`newrun-${i}-waiting`); const seen = [[Date.now() - at, await hosts()]], late = Date.now() - at; let did = 'nothing'; if (how === 'server') did = q.guest('qarun', 'guest-typing.sh', 'signal', 'KILL'); if (how === 'stop') { did = q.wsl('--terminate', 'qarun'); q.hold('qarun') }
    let id1 = id0, newAt = null; while (Date.now() - at < 44000) { const h = await hosts(); if (h !== seen.at(-1)[1]) seen.push([Date.now() - at, h]); if (how !== 'nothing' && newAt === null && /ready/.test(h)) { id1 = await runId(); if (id1 && id1 !== id0) newAt = Date.now() - at } await sleep(300) }
    const before = await reads(); await js(`window.__qaReadDelayMs=0;return 1`); const a = await until(tag, first, 60000), l = await look(), end = Date.now() - at; await q.shot(`newrun-${i}-first`); const state = await hosts(); await tab(second); const b = await until(tag, second, 20000); await tab(first); const c = a.ms === null ? await until(tag, first, 15000) : null
    const o = { i, how, file: first, hostReadyFirst: wasReady, runId: [id0?.slice(0, 8), id1?.slice(0, 8)], changedAt: late, newRunSeenAt: newAt, did: String(did).slice(0, 200), whileWaiting: l0, hostStates: seen, hostAtTheEnd: state, shows: a.ms !== null, lookedUntil: end, onScreen: a.ms === null ? l : undefined, otherFile: b.ms !== null, afterChangingTabs: c && c.ms !== null, unsavedKept: (await drafts()).some(([k, v]) => k === 'dirty.txt' && v.includes(WORD.trim())), readsBeforeTheEnd: before?.map(([t, f, w]) => [t - at, f.split('/').pop(), w]), reads: (await reads())?.map(([t, f, w]) => [t - at, f.split('/').pop(), w]) }; all.push(o); log(`RESULT new run ${i}: ${short(o, 4500)}`)
    if (!await ready(3)) { log('host button ' + short(await hostButton())); await ready(90); await q.leaveSettings(); await sleep(3000) }
  }
  log('RESULT new run, all [what was done, new run id seen, file shows, after changing tabs]: ' + short(all.map((o) => [o.how, o.newRunSeenAt, o.shows, o.afterChangingTabs])))
}
/** needs the test-only build whose file reads wait qaReadDelayMs before the answer is used: during that wait the host's connection changes */
async function delayed(tag, id) {
  const reads = () => js(`return window.__qaReads??null`).catch(() => null), all = [], hosts = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.state).join()`).catch(String), set = (ms) => js(`localStorage.setItem('qaReadDelayMs',A.v);return localStorage.getItem('qaReadDelayMs')`, { v: String(ms) }); let i = 0
  for (const how of ['nothing', 'bridge', 'bridge', 'bridge', 'stop', 'stop']) {
    i++; const first = i % 2 ? 'dirty.txt' : 'clean.txt', second = i % 2 ? 'clean.txt' : 'dirty.txt'; await tab(first); log('delay set ' + await set(20000)); await sleep(12000); await q.killApp(); await sleep(4000); q.hold('qarun'); await step(`delayed start ${i}, ${how}`, () => q.startApp(tag, OFF)); const t0 = Date.now()
    let r; while (Date.now() - t0 < 90000) { r = await reads(); if (r?.some((x) => x[2] === 'answered' && x[1].endsWith(first))) break; await sleep(200) } const at = r?.find((x) => x[2] === 'answered' && x[1].endsWith(first))?.[0], p0 = pairing(tag); if (!at) { log(`RESULT delayed ${i}: SETUP, no read of ${first} seen, ${short(r)}`); await q.shot(`delayed-${i}-no-read`); continue }
    const late = Date.now() - at, seen = [[Date.now() - at, await hosts()]]; let did = 'nothing'; if (how === 'bridge') { did = []; for (const b of bridges()) did.push(await end(b)) } if (how === 'stop') { did = q.wsl('--terminate', 'qarun'); q.hold('qarun') } const done = Date.now() - at; await set(0)
    for (const t = Date.now(); Date.now() - t < 45000;) { const h = await hosts(); if (h !== seen.at(-1)[1]) seen.push([Date.now() - at, h]); if (Date.now() - at > 22000 && /ready/.test(h)) break; await sleep(200) } let pressed = null; if (!await ready(3)) { pressed = await hostButton(); await ready(90); await q.leaveSettings(); await sleep(2000) }
    const a = await until(tag, first, 60000), l = await look(); await q.shot(`delayed-${i}-first`); await tab(second); const b = await until(tag, second, 20000); await tab(first); const c = a.ms === null ? await until(tag, first, 15000) : null; const o = { i, how, file: first, changeAfterTheRead: [late, done], did, hostStates: seen, connectPressed: pressed && true, shows: a.ms !== null, onScreen: a.ms === null ? l : undefined, otherFile: b.ms !== null, afterChangingTabs: c && c.ms !== null, unsavedKept: (await drafts()).some(([k, v]) => k === 'dirty.txt' && v.includes(WORD.trim())), pairingLines: pairing(tag) - p0, reads: (await reads())?.map(([t, f, w]) => [t - at, f.split('/').pop(), w]) }; all.push(o); log(`RESULT delayed ${i}: ${short(o, 3500)}`)
  }
  log('RESULT delayed, all [what changed, file shows, after changing tabs]: ' + short(all.map((o) => [o.how, o.shows, o.afterChangingTabs])))
}
// both builds in one job, on one profile and one distro: the job's build (PR) and the same tree with main's files. Only out/main, out/preload and out/renderer change places
const PARTS = ['main', 'preload', 'renderer'], kept = (b, d) => join(q.tmp, `out-${b}`, d)
function buildBoth() {
  const keep = (b) => { for (const d of PARTS) cpSync(join(q.root, 'out', d), kept(b, d), { recursive: true }) }; keep('PR')
  log('main files ' + q.sh('git', ['-C', q.root, 'apply', '--whitespace=nowarn', join(import.meta.dirname, 'patches', 'start-timing-main-renderer.patch')]) + ' | ' + q.sh('git', ['-C', q.root, 'add', '-A', 'src']) + ' tree ' + q.sh('git', ['-C', q.root, 'write-tree']))
  const t = Date.now(), r = spawnSync('pnpm exec electron-vite build --mode e2e', { cwd: q.root, shell: true, encoding: 'utf8', timeout: 900000, windowsHide: true, maxBuffer: 1 << 28 }); log(`main built in ${Math.round((Date.now() - t) / 1000)} s, exit ${r.status} ${r.status ? `${r.stdout}${r.stderr}`.slice(-1500) : ''}`); if (r.status) throw new Error('SETUP: main does not build'); keep('main')
}
const use = (b) => { for (const d of PARTS) { rmSync(join(q.root, 'out', d), { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); cpSync(kept(b, d), join(q.root, 'out', d), { recursive: true }) } log(`build in place: ${b}`) }
async function timing(tag, id) {
  const all = []
  for (const [i, b] of ['PR', 'main', 'PR', 'main', 'PR', 'main'].entries()) {
    await tab('dirty.txt'); await sleep(8000); await q.killApp(); await sleep(4000); use(b); let since = Date.now(); q.wsl('--terminate', 'qarun'); for (const t = Date.now(); Date.now() - t < 120000 && Date.now() - since < 20000; await sleep(500)) if (up()) { since = Date.now(); q.wsl('--terminate', 'qarun') } if (up()) { log(`SETUP: ${i + 1}, the distro does not stay stopped`); return }
    await step(`start ${i + 1}, ${b}, distro stopped`, () => q.startApp(tag, OFF)); await sleep(40000); await js(`g().setActiveView('terminal');g().setActiveWorktree(A.id);await zz(1500);return 1`, { id }); log('tab ' + await tab('dirty.txt')); await sleep(12000); if (up()) log('SETUP: the distro runs before Start')
    await js(`window.__qaT=[];addEventListener('click',e=>{const b=e.target.closest?.('button');if(b&&/^Start/.test(b.innerText.trim()))__qaT.push([Date.now(),'click on Start'])},true);let s='',v=null;setInterval(()=>{const h=g().wslHostStatuses?.['wsl:qarun']?.state??'none';if(h!==s)__qaT.push([Date.now(),'host '+(s=h)]);const e=[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent),n=!!e&&e.innerText.replace(/\\u00a0/g,' ').includes('UNSAVED-TEXT');if(n!==v){v=n;__qaT.push([Date.now(),n?'editor visible':'no editor'])}},50);return 1`); await sleep(1000)
    const c = await q.click(q.rect(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/^Start( |$)/.test(b.innerText.trim())).sort((a,b)=>Math.abs(a.getBoundingClientRect().x-500)-Math.abs(b.getBoundingClientRect().x-500))[0]`)), a = await until(tag, 'dirty.txt', 120000); await sleep(3000); await q.shot(`timing-${i + 1}-${b}`)
    const [ev, reads] = await js(`return [window.__qaT,window.__qaReads??[]]`), t0 = ev.find((x) => x[1] === 'click on Start')?.[0]; if (!t0) { log(`RESULT timing ${i + 1}, ${b}: SETUP, no click on Start seen (${c})`); continue }
    const line = [...ev.map(([t, x]) => [t - t0, x]), ...reads.map(([t, f, x]) => [t - t0, `read ${f.split('/').pop()} ${x}`])].filter(([t]) => t >= 0).sort((x, y) => x[0] - y[0]), first = (re) => line.find(([, x]) => re.test(x))?.[0] ?? null
    const r = { build: b, ready: first(/^host ready/), firstRead: first(/^read dirty.txt asked/), firstReadEnd: line.find(([, x]) => /^read dirty.txt (failed|answered)/.test(x)) ?? null, reads: line.filter(([, x]) => /^read dirty.txt asked/.test(x)).length, editor: first(/^editor visible/) }; all.push(r); log(`RESULT timing ${i + 1}, ${b}, ms after the click on Start: ${short(r)} | reads before Start ${reads.filter((x) => x[0] < t0).length} | ${short(line, 5000)}`)
  }
  log(`RESULT timing, all: ${short(all, 4000)}`)
}
export async function run(starts, then = false) {
  app(); const id = Date.now().toString(36).slice(-4), tag = 'rf' + id, w = 'rf' + id, p = `/home/u/${w}/cw`, all = []
  try {
    if (then === 'timing') buildBoth()
    const made = await hostProject(tag, w); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ${p} && echo content of clean > clean.txt && echo content of dirty > dirty.txt && ls`)); await sleep(3000)
    // The host was added by a direct call; one restart first, so that the window has read its host list the ordinary way
    await sleep(8000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold('qarun'); await step('start before the files are opened', () => q.startApp(tag, OFF)); if (!await ready(60)) { log(short(await hostButton())); if (!await ready(90)) throw new Error('SETUP: host not connected'); await q.leaveSettings() } await sleep(10000); await js(`g().setActiveWorktree(A.id);await zz(4000);return 1`, { id: made.id })
    const shown = async (n) => { for (let k = 0; k < 6; k++) { const l = await look(); if (l.text?.includes(n === 'clean.txt' ? 'content of clean' : 'content of dirty')) return true; const c = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&/^Retry$/.test(b.innerText.trim()))`)); if (/clicked/.test(c)) { log(`${n}: Orca said ${short(await js(`return (document.body.innerText.match(/Unable to load file[^]*?Retry/)||[''])[0]`))}, Retry pressed`); await q.shot(`open-${n}-${k}`) } await sleep(5000) } return false }
    if (then === 'newrun') await js(`window.__qaReadDelayMs=0;return 1`)
    for (const n of ['clean.txt', 'dirty.txt']) { log(`open ${n} ` + short(await openFile(p, n))); if (!await shown(n)) throw new Error(`SETUP: ${n} does not open before the first restart`) }
    log('open ' + short([await openFile(p, 'clean.txt'), await look(), await openFile(p, 'dirty.txt'), await look()])); const X = (await q.win('main')) ?? (await q.win('*')), at = await X.ev(q.rect(V)); if (!Array.isArray(at)) throw new Error('SETUP: no editor before the first restart'); await X.clickAt(at); await X.press('End', 35, 2); for (const c of WORD) await X.char(c); X.close(); await sleep(8000); log('typed ' + short(await look()) + ' drafts ' + short(await drafts())); if (!JSON.stringify(await drafts()).includes(WORD.trim())) throw new Error('SETUP: the text is not kept as unsaved'); await q.shot('before')
    for (let i = 1; i <= starts; i++) {
      const first = i % 2 ? 'dirty.txt' : 'clean.txt', second = i % 2 ? 'clean.txt' : 'dirty.txt'; log(`${first} on screen before the end: ` + short([await tab(first), await sleep(4000), await look()])); await sleep(4000)
      log('ended by force, the unsaved text is on disk ' + String(await q.killApp()).slice(0, 60)); await sleep(4000); q.hold('qarun'); await step(`start ${i}`, () => q.startApp(tag, OFF)); const before = pairing(tag), l0 = await look()
      const a = await until(tag, l0.tab in WANT ? l0.tab : first, 60000); await q.shot(`start-${i}-first`); const d = await drafts(), kept = d.filter(([k, v]) => k === 'dirty.txt' && v.includes(WORD.trim())).length; let help = null
      if (a.ms === null) { await js(`const o=Object.values(g().worktreesByRepo).flat().find(x=>x.id!==A.id);if(o)g().setActiveWorktree(o.id);await zz(4000);g().setActiveWorktree(A.id);await zz(1000);return 1`, { id: made.id }); help = await until(tag, l0.tab in WANT ? l0.tab : first, 20000); await q.shot(`start-${i}-after-switching`) }
      const c = await tab(second), b = await until(tag, second, 30000); await q.shot(`start-${i}-second`); const r = { start: i, onScreen: l0.tab, first: a, afterSwitching: help, second: [second, c, b], unsavedKept: kept === 1, pairingBefore: before, pairingAll: pairing(tag) }; all.push(r); log(`RESULT start ${i}: ${short(r, 1500)}`)
      if (pairing(tag)) log('LOG LINES ' + appLog(tag).split('\n').filter((l) => /pairing changed|Error occurred/.test(l)).slice(0, 12).join(' / ').slice(0, 1500))
    }
    if (then) await (then === 'delay' ? delayed : then === 'timing' ? timing : then === 'newrun' ? newRun : stopped)(tag, made.id)
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { log(`RESULT all ${short(all.map((r) => [r.onScreen, r.first.ms, r.second[0], r.second[2].ms, r.unsavedKept, r.pairingAll]), 3000)}`); try { await q.killApp() } catch {} process.exit(0) }
}

/** a new profile, the host added by the dialog or by the direct call, files opened right away: does Orca say it can't tell the file's host? */
export async function owner(...ways) {
  app(); const all = []; let i = 0
  for (const way of ways) {
    const id = `${++i}${Date.now().toString(36).slice(-4)}`, tag = 'ow' + id, w = 'ow' + id, p = `/home/u/${w}/cw`, r = { way }
    try {
      const envs = () => js(`return (g().runtimeEnvironments??[]).map(e=>e.id)`), made = await hostProject(tag, w, way === 'dialog' ? { add: byDialog } : {}); r.hostListInWindow = await envs()
      log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ${p} && echo content of one > one.txt && echo content of two > two.txt && echo content of three > three.txt && echo content of four > four.txt && ls`)); await sleep(3000)
      const seen = async (n) => { const t = Date.now(); let l, bad; while (Date.now() - t < 15000) { l = await look(); bad = await js(`return (document.body.innerText.match(/Unable to load file[^]*?Retry/)||[null])[0]`); if (bad || l.text?.includes(`content of ${n}`)) break; await sleep(250) } if (bad || !l.text) await q.shot(`${way}-${i}-${n}`); return bad ? bad.replace(/\n+/g, ' | ') : l.text?.includes(`content of ${n}`) ? 'shown' : `NOT SHOWN ${short(l)}` }
      for (const n of ['one', 'two']) { await openFile(p, `${n}.txt`); r[`${n}, opened by a call`] = await seen(n) }
      for (const n of ['three', 'four']) { let c; for (let k = 0; k < 10; k++) { c = await q.click(q.rect(`[...document.querySelectorAll('span,div')].filter(e=>e.offsetParent&&!e.children.length&&e.textContent.trim()==='${n}.txt'&&!e.closest('[role=tab],[data-tab-id]')).at(-1)`)); if (/clicked/.test(c)) break; await sleep(1500) } await sleep(1500); r[`${n}, clicked in the file list`] = [c, await seen(n)] }
      r.hostListAfter = await envs(); r.files = await js(`return (g().openFiles??[]).map(f=>[f.relativePath,f.runtimeEnvironmentId??null,!!f.operationProvenance])`); r.pairingLines = pairing(tag); if (JSON.stringify(r).includes('verify which host')) log('APP LOG ' + appLog(tag).slice(-3000))
    } catch (e) { r.threw = e.stack.slice(0, 400); await q.shot(`${way}-${i}-threw`).catch(() => '') }
    all.push(r); log(`RESULT ${way} ${i}: ${short(r, 2500)}`); try { await q.killApp() } catch {} await sleep(4000)
  }
  log('RESULT verify message seen: ' + short(all.map((r) => [r.way, JSON.stringify(r).includes('verify which host')]))); process.exit(0)
}
