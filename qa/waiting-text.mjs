// #83737: a text Orca holds for a workspace of a WSL host that is off. The held text is planted in the saved overlay file, as a second text of an open file; all clicks are real ones
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostProject, hostButton, ready } from './bridge-drop.mjs'
import { stored, edit } from './missing-workspace-texts.mjs'
import { editOverlay } from './session-edit.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun')
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', '-C', cwd, ...a], { encoding: 'utf8', windowsHide: true })
const repo = (p) => { mkdirSync(p, { recursive: true }); git(p, 'init', '-q', '-b', 'main'); writeFileSync(join(p, 'a.txt'), 'base\n'); git(p, 'add', '-A'); git(p, 'commit', '-qm', 'base'); return p }
const states = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.state).join()`).catch(String)
const toasts = () => js(`return [...document.querySelectorAll('[data-sonner-toast]')].filter(e=>e.dataset.removed!=='true').map(e=>({text:e.innerText.replace(/\\n+/g,' | ').slice(0,300),buttons:[...e.querySelectorAll('button')].map(b=>b.innerText.trim()||b.getAttribute('aria-label'))}))`).catch(() => [])
const TOAST = (re) => `[...document.querySelectorAll('[data-sonner-toast]')].find(e=>e.dataset.removed!=='true'&&${re}.test(e.innerText))`, WAIT = '/is waiting for/', BACK = '/Recovered unsaved text/'
const press = (re, name) => q.click(q.rect(`[...(${TOAST(re)})?.querySelectorAll('button')??[]].find(b=>${name}.test(b.innerText.trim()||b.getAttribute('aria-label')||''))`))
const has = async (re) => (await toasts()).filter((t) => re.test(t.text))
/** a real click on the workspace in the sidebar */
const card = async (path) => { const c = await js(`const n=p=>p.replace(/\\\\/g,'/').toLowerCase(),w=Object.values(g().worktreesByRepo).flat().find(w=>n(w.path)===n(A.path));if(!w)return 'NOT LISTED';const e=[...document.querySelectorAll('[data-worktree-id]')].find(e=>(e.dataset.worktreeId===w.id||decodeURIComponent(e.dataset.worktreeId)===w.id)&&e.getClientRects().length);if(!e)return 'NO ROW '+[...document.querySelectorAll('[data-worktree-id]')].map(e=>e.dataset.worktreeId);e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+Math.min(60,r.width/2),r.y+14]`, { path }); if (!Array.isArray(c)) return String(c); return q.click(`return ${JSON.stringify(c)}`) }
const look = async (t, tag, word) => {
  const s = await js(`const has=v=>typeof v==='string'&&v.includes(A.word);return {open:Object.entries(g().editorDrafts||{}).filter(([,v])=>has(v)).map(([k,v])=>{const f=(g().openFiles||[]).find(f=>f.id===k)||{};return {file:f.filePath??decodeURIComponent(k).slice(-80),workspace:(f.worktreeId||'').replace(/^.*?::/,'')}}),waiting:Object.values(g().strandedEditorDrafts||{}).flat().filter(d=>has(d.dirtyDraftContent)).length,active:(g().activeWorktreeId||'').replace(/^.*?::/,''),editor:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.slice(0,150)),strip:[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim().slice(0,50))}`, { word }).catch((e) => ({ error: String(e) }))
  s.notices = await toasts(); await q.shot(`${tag}-${t.replace(/\W+/g, '-')}`); log(`RESULT ${tag}, ${t}: held text open ${s.open?.length} times, waiting ${s.waiting}, distro running ${up()}, host ${await states()}, saved in ${short(stored(tag, word))} | ${short(s)}`); return s
}
const stayOff = async (ms) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(500)) if (up()) return `STARTED within ${Date.now() - t} ms`; return `stayed stopped for ${ms / 1000} s` }
const stop = async () => { for (let k = 0; k < 5; k++) { await q.stopDistro('qarun'); if (!up()) return } throw new Error('SETUP: the distro does not stay stopped') }
/** Orca with the host stopped, the held text waiting, nothing clicked yet */
async function setup(n) {
  const w = `w${n}${Date.now().toString(36).slice(-4)}`, tag = 'wt' + w, word = 'HELD' + w, HOST = `/home/u/${w}/cw`, HERE = repo(join(q.tmp, w, 'here')); await hostProject(tag, w)
  await step('local project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id]?.map(w=>w.path)`, { p: HERE })); const o = await openIt(HOST); if (!o?.id) throw new Error('SETUP: the host project does not open'); let typed = null; for (let i = 0; i < 4 && !typed?.[1]?.drafts?.length; i++) { typed = await step('unsaved text in the tab', () => edit(`${HOST}/a.txt`, o.id, 'a.txt', 'TAB' + w)); await sleep(2000) } if (!typed?.[1]?.drafts?.length) throw new Error('SETUP: no text typed'); await sleep(8000)
  await openIt(HERE); await sleep(9000); log('ended by force ' + String(await q.killApp().catch(String)).slice(0, 60)); await sleep(2000); await stop()
  const m = editOverlay(tag, (v) => { let c = 0; for (const s of Object.values(v.servers || {})) for (const b of Object.values(s.byWindow || {})) for (const d of Object.values(b.drafts || {})) if (String(d.worktreeId).endsWith(HOST) && /\/a\.txt$/.test(d.filePath)) { d.strandedDrafts = [{ ...d, strandedDrafts: undefined, dirtyDraftContent: word }]; c++; log('PLANTED ' + short(d)) } return c }); if (m !== 1) throw new Error(`SETUP: ${m} saved drafts to plant the text at`)
  await step('start with the distro stopped', () => q.startApp(tag, OFF)); await sleep(20000); const s = await look('after the start, nothing clicked', tag, word); if (s.waiting !== 1) throw new Error(`SETUP: the text is not waiting (waiting ${s.waiting}, open ${s.open?.length})`); if (up()) throw new Error('SETUP: the distro runs after the start'); return { w, tag, word, HOST, HERE }
}
const go = async (c, path, t) => { const at = await card(path); await sleep(6000); const s = await look(t, c.tag, c.word); log(`clicked the row of ${path}: ${at}`); if (s.active.replace(/\\/g, '/').toLowerCase() !== path.replace(/\\/g, '/').toLowerCase()) log(`SETUP: ${s.active} is active, not ${path}`); return s }
const waiting = (s) => short(s.notices.filter((t) => /is waiting for/.test(t.text)))
const startIt = async () => { q.hold('qarun'); const self = await ready(40); const by = self ? 'by itself' : short(await hostButton()); const ok = await ready(120); if (!self) await js(`g().setActiveView('terminal');return 1`); log(`distro started from outside, host ready ${ok}, ${by}`); return ok }
const cases = {
  /** steps 1 and 2 */
  async here() {
    const c = await setup(1), a = await go(c, c.HERE, 'local project opened'), b = await go(c, c.HOST, 'WSL project opened'); log(`RESULT 1: after opening the local project: notice ${waiting(a)}; after opening the WSL project: notice ${waiting(b)}; distro ${await stayOff(45000)}`)
    const d = await go(c, c.HERE, 'back on the local project'); log(`RESULT 2, local project in front: notice ${waiting(d)}`); const k = await press(WAIT, '/^Open here$/'); await sleep(5000); const e = await look('after Open here', c.tag, c.word); log(`RESULT 2, Open here (${k}): held text open ${e.open?.length} times ${short(e.open)}, still waiting ${e.waiting}, notice ${waiting(e)}, distro ${await stayOff(20000)}`)
    await startIt(); await sleep(30000); const f = await look('distro started after Open here', c.tag, c.word); const g1 = await go(c, c.HOST, 'WSL project opened, distro runs'); log(`RESULT 2, distro started: held text open ${f.open?.length} and then ${g1.open?.length} times (must be 1), waiting ${g1.waiting}`)
    for (const i of [1, 2]) { await sleep(6000); await q.killApp().catch(String); await sleep(2000); await step(`restart ${i}`, () => q.startApp(c.tag, OFF)); await ready(60); await sleep(20000); const r = await look(`restart ${i}`, c.tag, c.word), r2 = await go(c, c.HOST, `restart ${i}, WSL project opened`); log(`RESULT 2, restart ${i}: held text open ${r.open?.length} and then ${r2.open?.length} times (must be 1), waiting ${r2.waiting}, notices ${short(r2.notices)}`) }
  },
  /** step 3 */
  async closed() {
    const c = await setup(3), a = await go(c, c.HOST, 'WSL project opened'); if (!/waiting for/.test(waiting(a))) throw new Error('no notice to close'); const k = await press(WAIT, '/close/i'); await sleep(3000); const b = await look('notice closed', c.tag, c.word); await go(c, c.HERE, 'local project after closing'); const d = await go(c, c.HOST, 'WSL project again'); await sleep(15000); const e = await look('15 s later', c.tag, c.word); log(`RESULT 3: notice ${waiting(a)}; closed (${k}): ${waiting(b)}; WSL project opened again: ${waiting(d)}, 15 s later ${waiting(e)}; text still waiting ${e.waiting}`)
    await q.killApp().catch(String); await sleep(2000); if (up()) await stop(); await step('next start', () => q.startApp(c.tag, OFF)); await sleep(20000); const f = await look('next start, nothing clicked', c.tag, c.word), h = await go(c, c.HERE, 'next start, local project'), g1 = await go(c, c.HOST, 'next start, WSL project'); log(`RESULT 3, next start: before a click ${waiting(f)}, local project ${waiting(h)}, WSL project ${waiting(g1)}; distro running ${up()}`)
  },
  /** steps 4 and 5; the pointer rests on the second notice, so it stays up while the distro is stopped again */
  async returns() {
    const c = await setup(4), a = await go(c, c.HOST, 'WSL project opened'), b = await go(c, c.HERE, 'local project in front'); log(`RESULT 4, before: ${waiting(a)} then ${waiting(b)}`); const t0 = Date.now(), seen = []; let last = null, note = null, clicked = false; q.hold('qarun')
    while (Date.now() - t0 < 180000 && !note) { const l = await toasts(), x = short(l); if (x !== last) { seen.push([Date.now() - t0, l.map((t) => t.text)]); last = x } note = l.find((t) => /Recovered unsaved text/.test(t.text)); if (!note && !clicked && Date.now() - t0 > 60000 && !/ready/.test(await states())) { clicked = true; log('host does not connect by itself: ' + short(await hostButton())); await js(`g().setActiveView('terminal');return 1`) } await sleep(300) }
    log(`RESULT 4, notices after the distro started, [ms, texts]: ${short(seen)}`); if (!note) { await look('no notice in 180 s', c.tag, c.word); return log('RESULT 4: NO "Recovered unsaved text" notice in 180 s') }
    const at = await js(q.rect(TOAST(BACK))), W = await q.win(); if (Array.isArray(at)) for (const dx of [0, 4]) await W.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0] - 40 + dx, y: at[1] }); W.close(); const s = await look('recovered notice', c.tag, c.word); log(`RESULT 4: notice ${short(note)}; held text open ${s.open?.length} times ${short(s.open)}, on screen ${s.active}, waiting notice ${waiting(s)}`)
    const off = q.wsl('--terminate', 'qarun'); await sleep(4000); const still = await has(/Recovered unsaved text/), ran = up(), host = await states(); if (!still.length || ran) return log(`RESULT 5: SETUP, notice up ${still.length}, distro running ${ran} ${off}`); const k = await press(BACK, '/^Show$/'); const on = await stayOff(45000), e = await look('after Show', c.tag, c.word); log(`RESULT 5, distro stopped again (host ${host}), Show (${k}): distro ${on}; on screen ${e.active}, editor ${short(e.editor)}, tabs ${short(e.strip)}`)
    await startIt(); await sleep(15000); const f = await look('distro started again', c.tag, c.word); log(`RESULT 5, distro started again: held text open ${f.open?.length} times (must be 1)`)
  }
}
export async function run(...names) { app(); for (const n of names) { try { log(`##### ${n}`); await cases[n]() } catch (e) { log(`CASE ${n} THREW ` + e.stack); await q.shot(`threw-${n}`).catch(() => '') } await q.killApp().catch(() => '') } process.exit(0) }
