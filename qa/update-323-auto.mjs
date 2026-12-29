// qa77188's update-323.mjs plus three cases with Orca's own moves on at the first start: autoonline, autostopped, autoquiet
// First starts of the build under test on a profile of the released v1.4.323 with projects opened from Windows that never moved: WSL projects offline, not offline, offline with the distro stopped, and offline with Orca's own moves on. No agent involved
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { answers, terminal } from './bridge-drop.mjs'
import { make, back, update, look, places, use, OLD, NEW } from './from-323.mjs'
import { asPrerelease } from './released.mjs'
import { cases, verdict } from './mv.mjs'
import { record, watch } from './settle.mjs'
const { step, log, js, sleep } = q, TAG = 'upd', W = 'upd1', off = { ORCA_WSL_MOVE_AUTO: '0' }, P = places(W), KEYS = ['distro', 'worktree', 'drive', 'plain'], HOST = { distro: `/home/u/${W}/cw`, worktree: `/home/u/${W}/side` }, short = (x, n = 700) => JSON.stringify(x)?.slice(0, n)
const up = () => q.running().split(',').includes('qarun'), norm = (p) => String(p).replace(/\\/g, '/').toLowerCase()
/** every line the workspace's first terminal holds, also those scrolled out of view */
const lines = () => js(`const m=window.__paneManagers?.get((g().tabsByWorktree[g().activeWorktreeId]||[])[0]?.id);const b=(m?.getActivePane?.()??m?.getPanes?.()[0])?.terminal?.buffer.active;if(!b)return 'NO BUFFER';const o=[];for(let i=0;i<b.length;i++){const l=b.getLine(i);if(l.isWrapped&&o.length)o[o.length-1]+=l.translateToString(true);else o.push(l.translateToString(true))}return o.join('\\n').trim()`).catch(String)
const front = async (re) => { const c = await q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&${re}.test(e.innerText.trim()))`)); await sleep(4000); return c }
const body = () => js(`return document.body.innerText.replace(/\\n+/g,' | ')`)
/** opens the workspace and its file tab; what is on screen */
async function file(p, k, t) { const o = await openIt(p).catch(String); const c = await front('/^a\\.txt/'); let s = ''; for (let i = 0; i < 15; i++) { s = String(await body()); if (s.includes(`TEXT${k}${W}`)) break; await sleep(1000) } await q.shot(`${t}-${k}-file`.replace(/\W+/g, '-')); return { opened: !!o?.id, tab: c, text: s.includes(`TEXT${k}${W}`), offline: /are offline/.test(s), broken: /Unable to load file/.test(s), says: s.match(/Unable to load file[^]{0,200}/)?.[0] } }
/** the terminal's whole saved text, not only the rows on screen: OLDTERM was typed before 60 more lines, so it is far above the visible part */
/** a packaged build gives no terminal buffer: the rows on screen, then those at the top after scrolling up with the wheel */
const rows = () => js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>(e.querySelector('.xterm-rows')??e).innerText.replace(/\\u00a0/g,' ')).join('\\n')`).catch(String)
async function scrolled() {
  const at = await js(`const b=[...document.querySelectorAll('.xterm')].find(e=>e.offsetParent)?.getBoundingClientRect();return b&&{x:b.left+b.width/2,y:b.top+b.height/2}`); if (!at) return 'NO TERMINAL'; const bottom = String(await rows()), W = await q.win(), wheel = async (d) => { for (let i = 0; i < 25; i++) await W.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: d }); await sleep(1500) }
  // every screen from the top down, one after the other, without the rows two screens share
  await wheel(-400); const all = String(await rows()).split('\n'); let last = all.join('\n'); for (let i = 0; i < 60; i++) { await W.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...at, deltaX: 0, deltaY: 120 }); await sleep(250); const now = String(await rows()); if (now === last) { if (i > 3) break; continue } last = now; const l = now.split('\n'); let k = Math.min(l.length, all.length); while (k > 0 && all.slice(-k).join('\n') !== l.slice(0, k).join('\n')) k--; all.push(...l.slice(k)) }
  await wheel(400); W.close(); return all.join('\n') + '\n' + bottom
}
async function shell(k, t) { await terminal(); await sleep(3000); let old = String(await lines()); if (old === 'NO BUFFER') old = await scrolled(); const a = await answers().catch(String); await q.shot(`${t}-${k}-terminal`.replace(/\W+/g, '-')); const vis = String(await js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('\\n')`)); return { old: old.includes('OLDTERM' + k) && (k === 'plain' || /(^|\n)59\n60(\n|$)/.test(old)), lines: old.split('\n').length, marksOnScreen: vis.includes('OLDTERM' + k), works: !!a && !/ERR|Error/.test(String(a)), tail: old.slice(-160), answer: a } }
async function kept(t, s) { const paths = (s.worktrees ?? []).map(norm); verdict(`${t}: all projects and worktrees are listed`, KEYS.every((k) => paths.includes(norm(P[k]))), s.worktrees); verdict(`${t}: all unsaved texts are there`, KEYS.every((k) => (s.drafts ?? []).filter(([, v]) => String(v).includes(`TEXT${k}${W}`)).length === 1 || globalThis.SAVED?.(k)), s.drafts) }
async function windows(t, drive = true) { for (const k of ['plain', ...(drive ? ['drive'] : [])]) { const f = await file(P[k], k, t); verdict(`${t}: ${k} opens with its text`, f.opened && f.text && !f.offline && !f.broken, f); const s = await shell(k, t); verdict(`${t}: ${k}, terminal answers`, s.works, s); verdict(`${t}: ${k}, old terminal lines kept`, s.old, s.tail) } }
async function offlineScreens(t) { for (const k of ['distro', 'worktree']) { const f = await file(P[k], k, t); verdict(`${t}: ${k} says it is offline and shows the unsaved text`, f.opened && f.text && f.offline, f) } }
const mustBe = (ok, now) => { log(`PROOF wslBridgeOffline=${now}, as asked ${ok}`); if (!ok) throw new Error('SETUP: Orca reports wslBridgeOffline=' + now + ', not what this case asked for') }
async function again(t, on) { log('ended by force ' + String(await q.killApp().catch(String)).slice(0, 50)); await sleep(3000); await step(`second start, ${t}`, () => q.startApp(TAG, { ...off, ORCA_QA_WSL_BRIDGE_OFFLINE: on })); await sleep(15000); const s = await look(TAG, W, `${t}, second start`); mustBe(s.offline === (on === 'on'), s.offline); await kept(`${t}, second start`, s) }
async function onHost(t) { for (const k of ['distro', 'worktree']) { const f = await file(HOST[k], k, t); verdict(`${t}: ${k} opens on the WSL host with its text`, f.opened && f.text && !f.offline && !f.broken, f); const s = await shell(k, t); verdict(`${t}: ${k}, terminal answers on the host`, s.works, s); verdict(`${t}: ${k}, old terminal lines kept`, s.old, s.tail) } const s = await look(TAG, W, `${t}, on the host`); verdict(`${t}: every text exactly once`, KEYS.every((k) => (s.drafts ?? []).filter(([, v]) => String(v).includes(`TEXT${k}${W}`)).length === 1 || globalThis.SAVED?.(k)), s.drafts); verdict(`${t}: no copy of the old rows left`, !(s.worktrees ?? []).some((p) => /wsl\.localhost/i.test(p)), s.worktrees) }
const OPEN = `[...document.querySelectorAll('[role=dialog]')].filter(e=>e.getClientRects().length)`
const press = async (sel, n = 20, wait = 500) => { let c; for (let i = 0; i < n; i++) { c = await q.click(q.rect(sel)).catch(String); if (/clicked/.test(String(c))) break; await sleep(wait) } return c }
/** the user's way: real clicks on the project's offline sign (or on the move card) and in the dialog; Orca adds the host and starts the distro by itself */
async function move(t, by = 'sign') {
  const before = q.running(), found = `[...document.querySelectorAll('[data-repo-wsl-bridge-offline]')].find(e=>e.getClientRects().length)`
  if (by === 'card') { await openIt(P.distro); await snooze(); log('Move… on the card ' + await press(`[...document.querySelectorAll('[data-testid=wsl-bridge-move-prompt] button')].find(b=>/^Move/.test(b.innerText.trim()))`)) }
  else if (by === 'strip' || by === 'strip-running') { log('open the project ' + short(await openIt(P.distro).catch(String), 200)); await sleep(5000); const S = `[...document.querySelectorAll('[data-wsl-bridge-offline-strip]')].find(e=>e.getClientRects().length)`; log('strip ' + await js(`return (${S})?.innerText.replace(/\\n+/g,' | ')??'NO STRIP'`)); await q.shot(`${t}-strip`.replace(/\W+/g, '-')); if (by === 'strip') verdict(`${t}: nothing started the distro before the click`, !up(), q.running()); log('Move in the strip ' + await press(`[...((${S})?.querySelectorAll('button')||[])].find(b=>/^Move to qarun host/.test(b.innerText.trim())&&!b.disabled)`)) }
  else { log('setup card ' + await press(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/close|dismiss/i.test((b.getAttribute('aria-label')||'')+b.innerText)&&/^Add a setup script/.test(b.parentElement?.innerText?.trim()||b.parentElement?.parentElement?.innerText?.trim()||''))`, 2)); await js(`const e=${found};e?.scrollIntoView({block:'center'});await zz(500);return !!e`); log('offline sign ' + await press(found)); await sleep(1500); await q.shot(`${t}-menu`.replace(/\W+/g, '-')); log('its menu ' + short(await js(`return [...document.querySelectorAll('[role=menu]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`))); log('Move to qarun host ' + await press(`[...document.querySelectorAll('[role=menuitem]')].find(e=>/^Move to qarun host/.test(e.innerText.trim()))`)) }
  const seen = []; let last = '', pressed = null, done = false; const t0 = Date.now(); while (Date.now() - t0 < 900000) { await sleep(1500); const d = await js(`const d=${OPEN};return {text:d.map(e=>e.innerText.replace(/\\n+/g,' | ')).join(' || ').slice(0,700),result:!!document.querySelector('[data-testid=wsl-move-result]'),messages:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,250)),moved:Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.l)}`, { l: HOST.distro }).catch(() => null); if (!d) continue; const now = short([d.text, d.messages, d.moved, q.running()], 1200); if (now !== last) { last = now; seen.push([Math.round((Date.now() - t0) / 1000), now]) } if (d.result || (d.moved && Date.now() - t0 > 20000)) { done = true; break } if (!pressed && d.text && !/Checking/.test(d.text)) { const c = await press(`${OPEN}.flatMap(e=>[...e.querySelectorAll('button')]).find(b=>/^Move( |$)/.test(b.innerText.trim())&&!b.disabled)`, 1); if (/clicked/.test(String(c))) { pressed = c; await q.shot(`${t}-dialog`.replace(/\W+/g, '-')) } } }
  log(`the move, dialog button ${pressed}: ${short(seen.slice(-14), 6000)}`); await q.shot(`${t}-result`.replace(/\W+/g, '-')); verdict(`${t}: a click on Move moves the projects`, done && !!pressed, { distroBefore: before, distroAfter: q.running(), seconds: Math.round((Date.now() - t0) / 1000) })
  if (!done) return; for (let i = 0; i < 40; i++) { if (await js('return g().repos.length>0').catch(() => false)) break; await sleep(1000) } await sleep(4000); await press(`${OPEN}.flatMap(e=>[...e.querySelectorAll('button')]).find(b=>/^(Done|Close)$/.test(b.innerText.trim()))`, 3); await sleep(6000); if (globalThis.ALSO) await globalThis.ALSO(t); await onHost(t)
}
/** the card about Windows projects takes the same place first */
async function snooze() { for (let i = 0; i < 4; i++) { if (await js(`return !!document.querySelector('[data-testid=wsl-bridge-move-prompt]')`)) return true; log('card in front: ' + short(await js(`return [...document.querySelectorAll('button')].filter(b=>/^Not now$/.test(b.innerText.trim())&&b.getClientRects().length).map(b=>b.parentElement.parentElement.innerText.replace(/\\n+/g,' | ').slice(0,200))`)) + ' Not now ' + await press(`[...document.querySelectorAll('button')].find(b=>/^Not now$/.test(b.innerText.trim())&&b.getClientRects().length&&!b.closest('[data-testid=wsl-bridge-move-prompt]'))`, 2)); await sleep(3000) } return js(`return !!document.querySelector('[data-testid=wsl-bridge-move-prompt]')`) }
const all = {
  async offline() { back(TAG); const t = 'offline', s = await update(TAG, W, 'offline'); verdict(`${t}: Orca really is offline for WSL`, s.offline === true, s.offline); mustBe(s.offline === true, s.offline); await kept(t, s); await offlineScreens(t); await windows(t); await again(t, 'on'); await move(`${t}, moved by hand`) },
  async stopped() { back(TAG); const t = 'distro stopped', s = await update(TAG, W, 'stopped'); verdict(`${t}: Orca really is offline for WSL`, s.offline === true, s.offline); mustBe(s.offline === true, s.offline); await kept(t, s); await offlineScreens(t); await windows(t, false); const end = Date.now() + 60000; let on = up(); while (!on && Date.now() < end) { await sleep(3000); on = up() } verdict(`${t}: the distro stays stopped while its projects are looked at`, !on, q.running()); await again(t, 'on'); log('distro after the second start ' + up()); await move(`${t}, moved by hand`) },
  async online() { back(TAG); const t = 'not offline', s = await update(TAG, W, 'online'); verdict(`${t}: Orca really is not offline for WSL`, s.offline === false, s.offline); mustBe(s.offline === false, s.offline); await kept(t, s); for (const k of ['distro', 'worktree']) { const f = await file(P[k], k, t); verdict(`${t}: ${k} opens with its text`, f.opened && f.text && !f.offline && !f.broken, f); const x = await shell(k, t); verdict(`${t}: ${k}, terminal answers`, x.works, x); verdict(`${t}: ${k}, old terminal lines kept`, x.old, x.tail) } await windows(t); await again(t, 'off'); await move(`${t}, moved by hand`, 'card') },
  async notnow() {
    back(TAG); const t = 'Not now before the update'; use(OLD); await step('v1.4.323 again', () => q.startApp(TAG, off)); await sleep(8000); await openIt(P.distro); await sleep(3000); const shown = await snooze(); await q.shot('notnow-card'); if (!shown) throw new Error('SETUP: v1.4.323 does not show the move card')
    log('Not now ' + await press(`[...document.querySelectorAll('[data-testid=wsl-bridge-move-prompt] button')].find(b=>/^Not now$/.test(b.innerText.trim()))`)); let rec = []; for (let i = 0; i < 20 && !/not-now/.test(String(rec)); i++) { await sleep(1500); rec = record(TAG) } log('record ' + short(rec)); if (!/not-now/.test(String(rec))) throw new Error('SETUP: the answer was not saved'); await sleep(8000); await q.killApp().catch(() => ''); await sleep(3000)
    use(NEW); asPrerelease(); await step('first start after the update, offline and automatic moves on', () => q.startApp(TAG, { ORCA_QA_WSL_BRIDGE_OFFLINE: 'on', ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' })); await sleep(15000); const s = await look(TAG, W, `${t}, after the update`); verdict(`${t}: Orca really is offline for WSL`, s.offline === true, s.offline); mustBe(s.offline === true, s.offline); await kept(t, s); log('window visible ' + short(await q.mainJs(`return [require('electron').BrowserWindow.getAllWindows().map(w=>w.isVisible()),require('electron').powerMonitor.getSystemIdleTime()]`).catch(String)))
    await offlineScreens(t); verdict(`${t}: not moved by itself in 12 min`, !(await watch(TAG, W, 720000, (x) => x, true)), record(TAG)); await move(`${t}, then Move`)
  },
  async auto() { back(TAG); const t = "offline, Orca's own move"; await update(TAG, W, 'offline'); await q.killApp().catch(() => ''); await sleep(3000); back(TAG); await step('first start, offline and automatic moves on', () => q.startApp(TAG, { ORCA_QA_WSL_BRIDGE_OFFLINE: 'on', ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' })); await sleep(5000); log('window visible ' + short(await q.mainJs(`return [require('electron').BrowserWindow.getAllWindows().map(w=>w.isVisible()),require('electron').powerMonitor.getSystemIdleTime()]`).catch(String))); const m = await watch(TAG, W, 900000, (x) => x, true); verdict(`${t}: Orca moves the project by itself`, m, record(TAG)); await q.shot('auto-moved'); if (m) { await sleep(20000); await onHost(t); await windows(t) } }
}

const AUTO = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }
/** the first start of the new build on the untouched v1.4.323 profile, nothing about the user's presence replaced: the test window is hidden */
async function firstAuto(t, offline) {
  use(NEW); asPrerelease(); await step(`first start, ${t}`, () => q.startApp(TAG, { ...AUTO, ORCA_QA_WSL_BRIDGE_OFFLINE: offline })); await sleep(5000)
  log('window visible, idle seconds ' + short(await q.mainJs(`const e=require('electron');return [e.BrowserWindow.getAllWindows().map(w=>w.isVisible()),e.powerMonitor.getSystemIdleTime()]`).catch(String)))
  return look(TAG, W, t)
}
const movedAlready = (s) => (s.worktrees ?? []).some((p) => norm(p) === HOST.distro)
/** after the move: nothing announced, reloaded or moved again */
async function quietStart(t, offline) {
  log('OK on the message about the move ' + await press(`[...document.querySelectorAll('[data-sonner-toast] button')].find(b=>/^OK$/.test(b.innerText.trim())&&/Orca moved your/.test(b.closest('[data-sonner-toast]').innerText))`, 6)); await sleep(3000); log('record after OK ' + short(record(TAG), 3000))
  log('quit ' + String(await q.quitApp().catch(String)).slice(0, 60)); await sleep(3000); const before = short(record(TAG), 5000)
  await step(`second start, ${t}`, () => q.startApp(TAG, { ...AUTO, ORCA_QA_WSL_BRIDGE_OFFLINE: offline })); await sleep(20000)
  const seen = () => js(`return {born:performance.timeOrigin,shown:[...document.querySelectorAll('[role=dialog],[data-sonner-toast],[data-testid=wsl-bridge-move-prompt]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300))}`)
  const a = await seen(), messages = new Set(a.shown); let b = a; for (let i = 0; i < 24; i++) { await sleep(5000); b = await seen(); for (const m of b.shown) messages.add(m) }
  verdict(`${t}, second start: the window is not reloaded in 2 min`, a.born === b.born, [a.born, b.born])
  verdict(`${t}, second start: nothing about moves or WSL is announced`, ![...messages].some((m) => /WSL|move|offline/i.test(m)), [...messages])
  log(`records before ${before} | after ${short(record(TAG), 5000)}`)
  const s = await look(TAG, W, `${t}, second start`); mustBe(s.offline === (offline === 'on'), s.offline); verdict(`${t}, second start: every text exactly once`, KEYS.every((k) => (s.drafts ?? []).filter(([, v]) => String(v).includes(`TEXT${k}${W}`)).length === 1), s.drafts)
}
async function autoCase(t, offline) {
  back(TAG); q.hold('qarun'); const s = await firstAuto(t, offline)
  verdict(`${t}: the offline switch is as asked`, s.offline === (offline === 'on'), s.offline); mustBe(s.offline === (offline === 'on'), s.offline)
  if (movedAlready(s)) log('moved before the first look'); else await kept(t, s)
  // not offline: the terminal still works from Windows until the move; no result if the move was faster
  if (offline === 'off' && !movedAlready(s)) { const f = await file(P.distro, 'distro', t), n = await look(TAG, W, `${t}, after opening`); verdict(`${t}: the project opens before the move`, movedAlready(n) && !(f.opened && f.text) ? null : f.opened && f.text && !f.offline && !f.broken, f) }
  const m = await watch(TAG, W, 900000, (x) => x, true); verdict(`${t}: Orca moves the projects by itself`, m, record(TAG)); await q.shot(`${t}-moved`.replace(/\W+/g, '-')); if (!m) return
  await sleep(20000); await onHost(t); await windows(t); await quietStart(t, offline)
}
Object.assign(all, {
  autoonline: () => autoCase("not offline, Orca's own move", 'off'),
  autoquiet: () => autoCase("offline, Orca's own move and a second start", 'on'),
  async autostopped() {
    back(TAG); const t = 'distro stopped, automatic moves on'
    for (let i = 0; i < 5 && up(); i++) await q.stopDistro('qarun'); if (up()) throw new Error('SETUP: the distro does not stay stopped')
    const s = await firstAuto(t, 'on'); verdict(`${t}: Orca really is offline for WSL`, s.offline === true, s.offline); mustBe(s.offline === true, s.offline); await kept(t, s); await offlineScreens(t)
    // two of Orca's own re-checks (every 5 min) fall into this time; asking for the running list starts nothing
    let started = null; for (const t0 = Date.now(); Date.now() - t0 < 720000 && started === null; await sleep(3000)) if (up()) started = Math.round((Date.now() - t0) / 1000)
    verdict(`${t}: Orca does not start the distro in 12 min`, started === null, started === null ? q.running() : `it runs after ${started} s`)
    verdict(`${t}: nothing moved`, !movedAlready(await look(TAG, W, `${t}, after 12 min`)), record(TAG))
    await move(`${t}, then Move`); await quietStart(t, 'on')
  }
})
all.stoppedstrip = async () => {
  back(TAG); const t = 'distro stopped, Move in the strip'
  for (let i = 0; i < 5 && up(); i++) await q.stopDistro('qarun'); if (up()) throw new Error('SETUP: the distro does not stay stopped')
  use(NEW); asPrerelease(); await step(`first start, ${t}`, () => q.startApp(TAG, { ...AUTO, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' })); await sleep(5000)
  // before anything of the distro is opened in this run: is its project marked in the sidebar?
  log('plain project in front ' + short(await openIt(P.plain).catch(String), 200)); const marks = {}
  for (const by of ['none', 'repo']) { await js(`g().setGroupBy?.(A.by);await zz(4000);return 1`, { by }); marks[by] = await js(`return {groupBy:g().groupBy,active:(g().activeWorktreeId||'').replace(/^.*?::/,''),marks:[...document.querySelectorAll('[data-repo-wsl-bridge-offline]')].filter(e=>e.getClientRects().length).map(e=>{let p=e;while(p&&!p.innerText?.trim())p=p.parentElement;return (e.getAttribute('aria-label')||'')+' | '+(p?.innerText??'').replace(/\\n+/g,' ').slice(0,80)}),okTabs:Object.entries(g().tabsByWorktree||{}).filter(([k,l])=>/ok$/.test(k)&&l.length).length,sidebar:[...document.querySelectorAll('[data-worktree-id]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' ').slice(0,60))}`); await q.shot(`never-opened-${by}`) }
  log('RESULT offline marks before the project was opened: ' + short(marks, 3000)); verdict(`${t}: marked as offline in the sidebar before it is ever opened in this run`, marks.none.marks.length + marks.repo.marks.length > 0, [marks.none.marks, marks.repo.marks]); if (up()) log('the distro runs already ' + q.running())
  if (NEVER) for (const by of ['none', 'repo']) verdict(`${t}: a project never opened in any run is marked, grouping ${by}`, marks[by].okTabs ? null : marks[by].marks.some((m) => /offline/i.test(m) && /\| (OK )?ok\b/i.test(m)), marks[by])
  const s = await look(TAG, W, t); verdict(`${t}: Orca really is offline for WSL`, s.offline === true, s.offline); mustBe(s.offline === true, s.offline); await kept(t, s); await offlineScreens(t)
  await move(t, 'strip'); await windows(`${t}, after the move`)
  if (NEVER) { const o = await openIt(`/home/u/${W}/ok`).catch(String); await sleep(4000); const x = await shell('ok', `${t}, after the move`); verdict(`${t}: the never opened project opens on the host with a working terminal`, !!o?.id && x.works, [o, x.answer]) }
}
all.stoppedclick = async () => {
  back(TAG); const t = 'distro stopped, automatic moves on (repeat)'
  for (let i = 0; i < 5 && up(); i++) await q.stopDistro('qarun'); if (up()) throw new Error('SETUP: the distro does not stay stopped')
  const s = await firstAuto(t, 'on'); verdict(`${t}: Orca really is offline for WSL`, s.offline === true, s.offline); mustBe(s.offline === true, s.offline); await kept(t, s); await offlineScreens(t)
  await sleep(60000); verdict(`${t}: still stopped and not moved before the click`, !up() && !movedAlready(await look(TAG, W, `${t}, before the click`)), record(TAG))
  await move(`${t}, then Move`); await windows(`${t}, then Move`)
}
const NEVER = !!globalThis.NEVER_OPENED
export async function run(...names) { app(); await make(TAG, W, { never: NEVER }); await cases(...names.map((n) => [n, all[n]])) }

export { AUTO, HOST, KEYS, P, TAG, W, all, autoCase, file, firstAuto, kept, move, movedAlready, mustBe, offlineScreens, onHost, press, quietStart, shell, short, up, windows, again }
