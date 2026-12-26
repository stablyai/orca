// #83862: a file tab that could not load because the distro is stopped; the host is connected again in Settings while the tab is out of sight. The tab is never clicked
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { hostProject, hostButton, ready } from './bridge-drop.mjs'
import { stored, edit } from './missing-workspace-texts.mjs'
const { step, log, js, sleep } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 2500) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun')
const look = async (word, shot) => { const s = await js(`const has=v=>typeof v==='string'&&v.includes(A.word);return {view:g().activeView,active:(g().activeWorktreeId||'').replace(/^.*?::/,''),held:Object.values(g().editorDrafts||{}).filter(has).length,waiting:Object.values(g().strandedEditorDrafts||{}).flat().filter(d=>has(d.dirtyDraftContent)).length,stopped:[...document.querySelectorAll('button')].filter(b=>b.getClientRects().length&&b.innerText.trim()==='Start'&&b.getBoundingClientRect().x<700&&/is stopped/.test(b.parentElement?.innerText??'')).length>0,cannotLoad:(document.body.innerText.match(/Unable to load file[\\s\\S]{0,120}/)||[null])[0],editor:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\u00a0/g,' ').slice(0,150)),strip:[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim().slice(0,40)),mounted:document.querySelectorAll('.monaco-editor').length,notes:[...document.querySelectorAll('[data-sonner-toast],[role=dialog]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,200))}`, { word }); if (shot) await q.shot(shot); return s }
/** a local project, in front when Orca starts, so that the host's files are never read before the distro stops */
const localRepo = async (w) => { const p = join(q.tmp, w, 'here'); mkdirSync(p, { recursive: true }); writeFileSync(join(p, 'l.txt'), 'local\n'); for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base']]) q.sh('git', ['-C', p, ...a]); await step('local project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return r?.path`, { p })); return p }
const unread = async (tag, HERE, HOST, k) => { log('local project in front ' + short((await openIt(HERE))?.path)); await sleep(9000); log('ended by force ' + String(await q.killApp().catch(String)).slice(0, 60)); q.hold('qarun'); await step(`start ${k}, distro running`, () => q.startApp(tag, OFF)); log('host ready ' + await ready(90) + ', in front ' + (await look('-')).active); await sleep(10000); await stop(); await openIt(HOST); await sleep(5000) }
const stop = async () => { for (let k = 0; k < 5; k++) { await q.stopDistro('qarun'); if (!up()) return } throw new Error('SETUP: the distro does not stay stopped') }
export async function run(times = 3) {
  app(); const all = []; const w = `f${Date.now().toString(36).slice(-4)}`, tag = 'fc' + w, HOST = `/home/u/${w}/cw`, word = 'KEEP' + w
  try {
    await hostProject(tag, w); await sleep(10000); const o = await openIt(HOST); if (!o?.id) throw new Error('SETUP: the host project does not open'); let typed; for (let i = 0; i < 4 && !(typed = await look(word)).held; i++) { await step('unsaved text', () => edit(`${HOST}/a.txt`, o.id, 'a.txt', word)); await sleep(2000) } if (!(typed = await look(word, 'typed')).held) throw new Error('SETUP: no text typed ' + short(typed)); for (let i = 0; i < 30 && !stored(tag, word).length; i++) await sleep(2000)
    const HERE = await localRepo(w)
    for (let k = 1; k <= times; k++) {
      try {
        await sleep(3000); await unread(tag, HERE, HOST, k)
        let a = await look(word, `${k}-before`); if (!a.cannotLoad && !a.stopped) { log('file tab brought to front ' + await q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&/a\\.txt/.test(e.innerText))`))); await sleep(6000); a = await look(word, `${k}-before`) }
        log(`try ${k}, before: ${short(a)}, distro running ${up()}`); if ((!a.stopped && !/stopped/.test(a.cannotLoad ?? '')) || up()) { log(`RESULT try ${k}: SETUP, the tab does not say that the distro is stopped`); all.push('setup'); q.hold('qarun'); await ready(60); continue }
        const c = await hostButton(); log('Connect ' + short(c)); const t0 = Date.now(), ok = await ready(120); log(`host ready ${ok} after ${Date.now() - t0} ms, Settings in front ${(await look(word)).view}`); if (!ok) { await q.shot(`${k}-not-ready`); log(`RESULT try ${k}: SETUP, the host did not connect`); all.push('setup'); q.hold('qarun'); continue } q.hold('qarun'); await sleep(3000)
        await js(`g().setActiveView('terminal');return 1`); const t1 = Date.now(); let b, loaded = null; while (Date.now() - t1 < 45000) { b = await look(word); if (!b.cannotLoad && b.editor.some((e) => e.includes(word))) { loaded = Date.now() - t1; break } await sleep(500) } await sleep(3000); b = await look(word, `${k}-back`)
        const tabs = b.strip.filter((x) => /a\.txt|recovered/.test(x)).length, good = loaded !== null && !b.cannotLoad && b.held === 1 && tabs === 1; all.push(good ? 'pass' : 'FAIL'); log(`RESULT try ${k}: ${loaded === null ? 'NOT LOADED BY ITSELF in 45 s' : `the file loaded by itself, seen ${loaded} ms after going back`}; unsaved text held ${b.held} time(s), waiting ${b.waiting}; file tabs ${tabs}; ${short(b)}`)
      } catch (e) { log(`RESULT try ${k}: THREW ${e.stack}`); all.push('threw'); await q.shot(`${k}-threw`).catch(() => ''); q.hold('qarun') }
    }
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') }
  log(`RESULT all: ${short(all)}`); await q.killApp().catch(() => ''); process.exit(0)
}

const fileTab = (n) => q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&e.innerText.trim().startsWith(${JSON.stringify(n)}))`))
/** two files that could not load, a.txt in front; Connect in Settings, then b.txt is opened from Settings. No Retry, no click on a tab afterwards */
export async function runTwo(times = 3) {
  app(); const all = [], w = `g${Date.now().toString(36).slice(-4)}`, tag = 'fd' + w, HOST = `/home/u/${w}/cw`, B = 'SECOND' + w
  try {
    await hostProject(tag, w); log('b.txt ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `echo ${B} > ${HOST}/b.txt; cat ${HOST}/b.txt`)); await sleep(15000); const o = await openIt(HOST); if (!o?.id) throw new Error('SETUP: the host project does not open')
    for (const n of ['b.txt', 'a.txt']) { await js(`await g().openFile({filePath:A.f,relativePath:A.n,worktreeId:A.id,language:'plaintext',mode:'edit'},{preview:false});await zz(4000);return 1`, { f: `${HOST}/${n}`, n, id: o.id }); log(`${n} opened ${short(await look(B, 'open-' + n[0]))}`) } await sleep(10000)
    const HERE = await localRepo(w)
    for (let k = 1; k <= times; k++) {
      try {
        await sleep(3000); await unread(tag, HERE, HOST, k); const said = {}
        for (const n of ['b.txt', 'a.txt']) { log(`${n} in front ${await fileTab(n)}`); await sleep(6000); const s = await look(B, `two-${k}-before-${n[0]}`); said[n] = s.stopped ? 'stopped card' : s.cannotLoad } log(`try ${k}, before ${short(said)}, distro running ${up()}`)
        if (Object.values(said).some((x) => !/stopped/.test(x ?? '')) || up()) { log(`RESULT two files, try ${k}: SETUP, not both files say that the distro is stopped`); all.push('setup'); q.hold('qarun'); await ready(60); continue }
        log('Connect ' + short(await hostButton())); const ok = await ready(120); log(`host ready ${ok}`); if (!ok) { log(`RESULT two files, try ${k}: SETUP, the host did not connect`); await q.shot(`two-${k}-not-ready`); all.push('setup'); q.hold('qarun'); continue } q.hold('qarun'); await sleep(3000)
        await q.ctrl('p', 80); await sleep(2500); let how = 'quick open'; const box = await js(`return document.activeElement?.tagName==='INPUT'?(document.activeElement.placeholder||'input'):null`); log('quick open in Settings: ' + short(box)); await q.shot(`two-${k}-quick-open`)
        if (box) { await q.type('b.txt'); await sleep(3000); const W = await q.win(); for (const type of ['keyDown', 'keyUp']) await W.send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) }); W.close(); await sleep(1000) }
        const t0 = Date.now(); let s = await look(B); if (s.view !== 'terminal') { how = 'store call: file and editor in one go'; await q.esc(); await js(`g().openFile({filePath:A.f,relativePath:'b.txt',worktreeId:A.id,language:'plaintext',mode:'edit'},{preview:false});g().setActiveView('terminal');return 1`, { f: `${HOST}/b.txt`, id: o.id }) }
        let loaded = null; while (Date.now() - t0 < 45000) { s = await look(B); if (!s.cannotLoad && s.editor.some((e) => e.includes(B))) { loaded = Date.now() - t0; break } await sleep(500) } await sleep(2000); s = await look(B, `two-${k}-after`); const good = loaded !== null && !s.cannotLoad; all.push(good ? 'pass' : 'FAIL')
        log(`RESULT two files, try ${k} (${how}): b.txt ${loaded === null ? 'NOT LOADED BY ITSELF in 45 s' : `loaded by itself, seen after ${loaded} ms`}; ${short(s)}`); log('a.txt in front afterwards ' + await fileTab('a.txt')); await sleep(5000); const a = await look('base', `two-${k}-first-file`); log(`RESULT two files, try ${k}: a.txt then ${a.cannotLoad ? 'STILL CANNOT LOAD' : 'shows ' + short(a.editor)}`)
      } catch (e) { log(`RESULT two files, try ${k}: THREW ${e.stack}`); all.push('threw'); await q.shot(`two-${k}-threw`).catch(() => ''); q.hold('qarun') }
    }
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('two-threw').catch(() => '') }
  log(`RESULT two files, all: ${short(all)}`); await q.killApp().catch(() => ''); process.exit(0)
}
