// #83862: a file tab that could not load because the distro is stopped; the host is connected again in Settings while the tab is out of sight. The tab is never clicked
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostProject, hostButton, ready } from './bridge-drop.mjs'
import { stored, edit } from './missing-workspace-texts.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun')
const look = async (word, shot) => { const s = await js(`const has=v=>typeof v==='string'&&v.includes(A.word);return {view:g().activeView,active:(g().activeWorktreeId||'').replace(/^.*?::/,''),held:Object.values(g().editorDrafts||{}).filter(has).length,waiting:Object.values(g().strandedEditorDrafts||{}).flat().filter(d=>has(d.dirtyDraftContent)).length,cannotLoad:(document.body.innerText.match(/Unable to load file[\\s\\S]{0,120}/)||[null])[0],editor:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\u00a0/g,' ').slice(0,150)),strip:[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim().slice(0,40)),mounted:document.querySelectorAll('.monaco-editor').length,notes:[...document.querySelectorAll('[data-sonner-toast],[role=dialog]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,200))}`, { word }); if (shot) await q.shot(shot); return s }
const stop = async () => { for (let k = 0; k < 5; k++) { await q.stopDistro('qarun'); if (!up()) return } throw new Error('SETUP: the distro does not stay stopped') }
export async function run(times = 3) {
  app(); const all = []; const w = `f${Date.now().toString(36).slice(-4)}`, tag = 'fc' + w, HOST = `/home/u/${w}/cw`, word = 'KEEP' + w
  try {
    await hostProject(tag, w); await sleep(10000); const o = await openIt(HOST); if (!o?.id) throw new Error('SETUP: the host project does not open'); let typed; for (let i = 0; i < 4 && !(typed = await look(word)).held; i++) { await step('unsaved text', () => edit(`${HOST}/a.txt`, o.id, 'a.txt', word)); await sleep(2000) } if (!(typed = await look(word, 'typed')).held) throw new Error('SETUP: no text typed ' + short(typed)); for (let i = 0; i < 30 && !stored(tag, word).length; i++) await sleep(2000)
    for (let k = 1; k <= times; k++) {
      try {
        await sleep(6000); log('ended by force ' + String(await q.killApp().catch(String)).slice(0, 60)); await sleep(2000); await stop(); await step(`start ${k}, distro stopped`, () => q.startApp(tag, OFF)); await sleep(15000); await openIt(HOST); await sleep(5000)
        let a = await look(word, `${k}-before`); if (!a.cannotLoad) { log('file tab brought to front ' + await q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&/a\\.txt/.test(e.innerText))`))); await sleep(6000); a = await look(word, `${k}-before`) }
        log(`try ${k}, before: ${short(a)}, distro running ${up()}`); if (!/stopped/.test(a.cannotLoad ?? '') || up()) { log(`RESULT try ${k}: SETUP, the tab does not say that the distro is stopped`); all.push('setup'); q.hold('qarun'); await ready(60); continue }
        const c = await hostButton(); log('Connect ' + short(c)); const t0 = Date.now(), ok = await ready(120); log(`host ready ${ok} after ${Date.now() - t0} ms, Settings in front ${(await look(word)).view}`); if (!ok) { await q.shot(`${k}-not-ready`); log(`RESULT try ${k}: SETUP, the host did not connect`); all.push('setup'); q.hold('qarun'); continue } q.hold('qarun'); await sleep(3000)
        await js(`g().setActiveView('terminal');return 1`); const t1 = Date.now(); let b, loaded = null; while (Date.now() - t1 < 45000) { b = await look(word); if (!b.cannotLoad && b.editor.some((e) => e.includes(word))) { loaded = Date.now() - t1; break } await sleep(500) } await sleep(3000); b = await look(word, `${k}-back`)
        const tabs = b.strip.filter((x) => /a\.txt|recovered/.test(x)).length, good = loaded !== null && !b.cannotLoad && b.held === 1 && tabs === 1; all.push(good ? 'pass' : 'FAIL'); log(`RESULT try ${k}: ${loaded === null ? 'NOT LOADED BY ITSELF in 45 s' : `the file loaded by itself, seen ${loaded} ms after going back`}; unsaved text held ${b.held} time(s), waiting ${b.waiting}; file tabs ${tabs}; ${short(b)}`)
      } catch (e) { log(`RESULT try ${k}: THREW ${e.stack}`); all.push('threw'); await q.shot(`${k}-threw`).catch(() => ''); q.hold('qarun') }
    }
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') }
  log(`RESULT all: ${short(all)}`); await q.killApp().catch(() => ''); process.exit(0)
}
