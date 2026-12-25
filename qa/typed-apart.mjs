// #82365: two windows show the same unsaved text of a host file and each types on. how: back (the second window's tab moves back) | stored (then the main tab, with the other text stored beside it, moves out) | early (after a restart the tab moves out before the stored text was recovered)
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { openIt, saved } from './drafts.mjs'
const { step, log, js } = q
export const typedApart = ({ begin, kill, tabMenu, menuItem, TAB, VIEW, off }) => async function apart(tag, w, how) {
  const P = await begin(tag, w), cw = P[0][2]
  await step('move', () => q.moveAll('qarun'), 900); await q.leaveSettings(); await q.sleep(6000); await openIt(cw); await q.click(TAB); await q.sleep(2000)
  const typeIn = async (key, word) => {
    const X = await q.win(key); if (!X) return log(`NO WINDOW ${key}`)
    let p; for (let i = 0; i < 60 && !Array.isArray(p); i++) { p = await X.ev(q.rect(VIEW)); if (!Array.isArray(p)) await q.sleep(200) }
    if (!Array.isArray(p)) { X.close(); return log(`NO EDITOR in ${key}`) }
    await X.clickAt(p); await X.press('End', 35, 2); for (const c of word) await X.char(c); await q.sleep(1500)
    log(`typed ${word}in ${key}: ${JSON.stringify(await X.ev(`return ${VIEW}?.innerText`))}`); X.close()
  }
  const texts = async (t) => {
    const r = await q.eachWindow(`return {drafts:Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).split('/').slice(-2).join('/'),v]),waiting:Object.values(g().strandedEditorDrafts||{}).flat().map(d=>d.dirtyDraftContent),open:(g().openFiles||[]).filter(f=>/a.*\\.txt/.test(f.filePath)).map(f=>[f.filePath.split('/').slice(-2).join('/'),f.isDirty])}`)
    for (const [k, x] of r) log(`TEXTS ${t}: ${String(k).slice(0, 8)} ${JSON.stringify(x)}`)
    await q.shot(`${tag}-${t.replace(/\W+/g, '-')}`); return JSON.stringify(r)
  }
  // the saved entries of this file, by window, as they are on disk
  const kept = (t) => { for (const f of q.stateFiles(tag).filter((f) => /remote-server-desktop-overlay\.json$/.test(f))) { const o = []; const walk = (v, at) => { if (v && typeof v === 'object') for (const [k, y] of Object.entries(v)) { if (/a( \(recovered\))?\.txt|ntitled/.test(k) && k.includes(w)) o.push([[...at, k].join(' > '), y]); else walk(y, [...at, k]) } }; try { walk(JSON.parse(readFileSync(f, 'utf8')), []) } catch (e) { o.push(String(e)) } log(`KEPT ${t}: ${o.length} entries`); for (const x of o) log(`KEPT ${t}: ${JSON.stringify(x).slice(0, 1800)}`) } }
  const count = (r, x) => r.split(x).length - 1
  const verdict = (t, r, ...words) => log(`RESULT ${how}, ${t}: ${words.map((x) => `${x} shown ${count(r, x)} times`).join(', ')}, recovered tabs ${count(r, '(recovered')}`)
  const end = async (t) => { await q.sleep(9000); log('end by force ' + (await q.killApp()).slice(0, 40)); await q.sleep(1500); log(`SAVED ${t}\n` + saved(tag, ['/' + w + '/'])); q.hold('qarun') }
  const restart = async (t) => { await end(t); await step('restart ' + t, () => q.startApp(tag, off)); await q.sleep(14000); await openIt(cw); await q.sleep(5000) }
  // the second window may load late: look again after a minute, then after another restart
  const later = async (word) => { await q.sleep(60000); verdict('a minute later', await texts('a minute later'), 'SECOND', 'MAINTEXT', word); await restart('a minute later'); kept('after a second restart'); verdict('after a second restart', await texts('after a second restart'), 'SECOND', 'MAINTEXT', word); await q.sleep(60000); verdict('a minute after that', await texts('a minute after that'), 'SECOND', 'MAINTEXT', word); await second(); if (how === 'stored') { kept('before the third restart'); await restart('third'); kept('after the third restart'); verdict('after a third restart', await texts('after a third restart'), 'SECOND', 'MAINTEXT', word); await second() } }
  const second = async () => { const Y = await q.win('*').catch(() => null); if (!Y?.send) return log('NO SECOND WINDOW at the end'); log('second window shows ' + JSON.stringify(await Y.ev(`return ${VIEW}?.innerText`).catch(String))); Y.close() }
  const out = async () => { await q.click(TAB); await q.sleep(1000); log(await tabMenu()); log(await menuItem('^Move to New Window')); await q.sleep(9000) }
  const rightClick = async (Y, p) => { for (const type of ['mousePressed', 'mouseReleased']) await Y.send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'right', clickCount: 1 }) }
  const home = async () => {
    const Y = await q.win('*'); if (!Y) return log('NO SECOND WINDOW')
    const p = await Y.ev(TAB); if (!Array.isArray(p)) { Y.close(); return log('NO TAB in the second window') }
    await rightClick(Y, p); await q.sleep(1200)
    log('its menu ' + JSON.stringify(await Y.ev(`return [...document.querySelectorAll('[role=menuitem]')].filter(e=>e.offsetParent).map(e=>e.innerText.trim())`)))
    const item = (re) => Y.ev(`const e=[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&new RegExp(A.re).test(e.innerText.trim()));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`, { re }).catch(() => null)
    let at = await item('^Move (back|to (Main )?Window)'); if (Array.isArray(at)) await Y.clickAt(at); await q.sleep(1500)
    at = await item('^(Move to )?Main Window'); if (Array.isArray(at)) await Y.clickAt(at)
    log('second step ' + JSON.stringify(at)); await q.sleep(9000); try { Y.close() } catch {}
  }
  await out()
  log('same file in the main window ' + JSON.stringify(await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);g().setActiveWorktree(w.id);await zz(800);await g().openFile({filePath:A.p+'/a.txt',relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(3500);return (g().openFiles||[]).filter(f=>f.worktreeId===w.id).map(f=>[f.filePath,f.isDirty])`, { p: cw })))
  const same = await texts('same text in both'); if (count(same, 'DRAFT-cw') < 2) log('NOTE: the main window did not take the same unsaved text; it starts from what it shows')
  if (how === 'closenewer') { // v1 = DRAFT-cw in both windows; v2 = NEWER, typed in window 2 as early as possible after a restart, then both windows are closed at once
    kept('both windows show v1'); await end('v1 in both windows'); const start = q.startApp(tag, off), t0 = Date.now(); let X = null, at = null
    while (Date.now() - t0 < 60000 && !Array.isArray(at)) { X ??= await q.win('*').catch(() => null); at = X ? await X.ev(q.rect(VIEW)).catch(() => null) : null; if (!Array.isArray(at)) await q.sleep(20) }
    if (!Array.isArray(at)) { await start; log('SETUP: window 2 shows no editor after the restart, case not run'); return kill() }
    const hosts = () => js(`return [(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.state),Object.keys(g().editorDrafts||{}).length,g().workspaceSessionReady]`).catch(String)
    const before = hosts(); await X.clickAt(at); await X.press('End', 35, 2); for (const c of 'NEWER ') await X.char(c); log(`typed in window 2 ${Date.now() - t0} ms after the start; the main window then: hosts, drafts, ready ${JSON.stringify(await Promise.race([before, q.sleep(3000)]))}`); await q.sleep(700); log('window 2 holds ' + JSON.stringify(await X.ev(`return Object.values(g().editorDrafts||{})`))); X.close(); await start.catch(() => '')
    const pre = await texts('v2 typed'); if (!/NEWER/.test(pre)) log('NOTE: v2 is not in a window before the close'); const closed = await q.mainJs(`const {BrowserWindow}=require('electron');const W=BrowserWindow.getAllWindows().sort((a,b)=>b.id-a.id);const n=W.length;W[0].close();await new Promise(r=>setTimeout(r,1500));if(n>1&&!W[1].isDestroyed())setTimeout(()=>W[1].close(),200);return n`).catch(String); log(`closed window 2, then the main window, of ${closed}`); await q.sleep(12000); kept('both windows closed'); await q.killApp().catch(() => '')
    q.hold('qarun'); await step('start again', () => q.startApp(tag, off)); await q.sleep(14000); await openIt(cw); await q.sleep(5000); kept('started again'); verdict('started again', await texts('started again'), 'NEWER', 'DRAFT-cw'); await q.sleep(30000); verdict('half a minute later', await texts('half a minute later'), 'NEWER', 'DRAFT-cw'); return kill()
  }
  const order = [['main', 'MAINTEXT '], ['*', 'SECOND ']]; if (how === 'quitmain') order.reverse(); for (const [k, x] of order) await typeIn(k, x); await q.sleep(3000)
  const b = await texts('typed on apart'); if (!/SECOND/.test(b) || !/MAINTEXT/.test(b)) { log('SETUP: a text is missing before the tab moves, case not run'); return kill() }
  if (/^quit/.test(how)) { // quitpop: the second window was edited last; quitmain: the main window was. Then Quit for the whole app, both windows open
    kept('before Quit'); const end = await step('quit the whole app', () => q.quitApp()); await q.killApp().catch(() => ''); log(`RESULT ${how}, Quit: ${/^quit cleanly/.test(String(end)) ? 'Orca ended by itself' : 'ORCA DID NOT END BY ITSELF, ended by force: not a normal quit'}`); q.hold('qarun'); kept('after Quit')
    for (const t of ['after a restart', 'after a second restart']) { await step(t, () => q.startApp(tag, off)); await q.sleep(14000); await openIt(cw); await q.sleep(5000); kept(t); const x = await texts(t); verdict(t, x, 'SECOND', 'MAINTEXT'); log(`RESULT ${how}, ${t}: both texts there ${/SECOND/.test(x) && /MAINTEXT/.test(x)}`); await second(); if (t === 'after a restart') { const e2 = await step('quit again', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold('qarun'); log('second quit ' + String(e2).slice(0, 30)) } }
    return kill()
  }
  kept('before the tab moves back'); await home(); kept('after the tab moved back'); verdict('tab moved back', await texts('tab moved back'), 'SECOND', 'MAINTEXT')
  if (how === 'back') for (const t of ['after a restart', 'after a second restart']) { await restart(t); verdict(t, await texts(t), 'SECOND', 'MAINTEXT') }
  if (how === 'stored') {
    await openIt(cw); await out(); kept('after the main tab moved out'); verdict('main tab moved out', await texts('main tab moved out'), 'SECOND', 'MAINTEXT'); await typeIn('*', 'MORE '); await q.sleep(4000); kept('after MORE')
  }
  if (how === 'savetwo') {
    await openIt(cw); await out(); verdict('main tab moved out', await texts('main tab moved out'), 'SECOND', 'MAINTEXT'); await typeIn('*', 'MORE ')
    const X = await q.win('*'); for (const type of ['rawKeyDown', 'keyUp']) await X.send('Input.dispatchKeyEvent', { type, key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 2 }); X.close(); await q.sleep(5000); kept('after saving in window 2'); log(`RESULT savetwo, on disk after saving ${JSON.stringify(q.wsl('-d', 'qarun', '-u', 'u', '--', 'cat', `${cw}/a.txt`))}`); verdict('saved', await texts('saved'), 'SECOND', 'MAINTEXT', 'MORE')
    for (const t of ['after a restart', 'after a second restart']) { await restart(t); kept(t); verdict(t + ' (MAINTEXT and MORE must be 0)', await texts(t), 'SECOND', 'MAINTEXT', 'MORE') }
    // a normal Save of the older text must not replace what was saved in window 2
    let Y = null; for (const k of ['*', 'main']) { const y = await q.win(k).catch(() => null); if (!y) continue; if (/SECOND/.test(await y.ev(`return ${VIEW}?.innerText`).catch(() => ''))) { Y = y; log(`SECOND is on screen in ${k}`); break } y.close() }
    if (!Y) log('SETUP: SECOND is on screen in no window, Save not pressed'); else {
      const see = () => Y.ev(`return {tab:g().openFiles.find(f=>f.id===g().activeFileId)?.filePath,editor:${VIEW}?.innerText,dirty:(g().openFiles||[]).filter(f=>f.isDirty).map(f=>f.filePath),disk:(document.body.innerText.match(/[^\\n]*(changed on disk|Overwrite|conflict|newer version)[^\\n]*/gi)||[]).slice(0,8),messages:[...document.querySelectorAll('[role=dialog],[role=alertdialog],[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300))}`).catch(String)
      const png = async (n) => { const c = await Y.send('Page.captureScreenshot', { format: 'png' }).catch(() => null); if (c?.result?.data) writeFileSync(join(q.out, `${tag}-${n}.png`), Buffer.from(c.result.data, 'base64')) }
      log('before Save ' + JSON.stringify(await see())); await png('before-save'); const p = await Y.ev(q.rect(VIEW)); await Y.clickAt(p); await q.sleep(500); for (const type of ['rawKeyDown', 'keyUp']) await Y.send('Input.dispatchKeyEvent', { type, key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: 2 }); await q.sleep(1500); log('1.5 s after Save ' + JSON.stringify(await see())); await png('after-save'); await q.sleep(5000)
      log('6 s after Save ' + JSON.stringify(await see())); Y.close(); const d = q.wsl('-d', 'qarun', '-u', 'u', '--', 'cat', `${cw}/a.txt`); log(`RESULT savetwo, normal Save of SECOND: on disk ${JSON.stringify(d)}, ${/MAINTEXT MORE/.test(d) && !/SECOND/.test(d) ? 'the saved text is kept' : 'THE SAVED TEXT WAS REPLACED'}`)
    }
  }
  if (how === 'stored') {
    await restart('after the move out'); kept('after a restart'); verdict('after a restart', await texts('after a restart'), 'SECOND', 'MAINTEXT', 'MORE'); await later('MORE')
  }
  if (/^early/.test(how)) { // earlyhold: the host's server is paused from before the start until the tab has left, like a host that answers late
    const freeze = (sig) => how === 'earlyhold' && log(`server ${sig}: ` + q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `pkill -${sig} -f [o]rcad; pgrep -cf [o]rcad`))
    await end('before the early move'); freeze('STOP')
    const rec = `return [Object.values(g().strandedEditorDrafts||{}).flat().map(d=>d.dirtyDraftContent),(g().openFiles||[]).filter(f=>/recovered/.test(f.filePath)).length]`
    const start = q.startApp(tag, off), t0 = Date.now(); let M = null, at = null
    while (Date.now() - t0 < 60000 && !Array.isArray(at)) { M ??= await q.win('main').catch(() => null); at = M ? await M.ev(q.rect(VIEW)).catch(() => null) : null; if (!Array.isArray(at)) await q.sleep(20) }
    if (!Array.isArray(at)) log('SETUP: no editor after the restart')
    else {
      log(`editor after ${Date.now() - t0} ms, waiting texts and recovered tabs ${JSON.stringify(await M.ev(rec))}`)
      await M.clickAt(at); await M.press('End', 35, 2); for (const c of 'EARLY ') M.char(c)
      const t = await M.ev(TAB); if (Array.isArray(t)) await rightClick(M, t)
      let m = null; for (let i = 0; i < 100 && !Array.isArray(m); i++) { m = await M.ev(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&/^Move to New Window/.test(e.innerText.trim()))`)); if (!Array.isArray(m)) await q.sleep(10) }
      const last = await M.ev(rec); if (Array.isArray(m)) await M.clickAt(m)
      log(`moved out ${Date.now() - t0} ms after the start at ${JSON.stringify(m)}, just before it: ${JSON.stringify(last)}`)
      if (!last?.[0]?.length) log('SETUP: the stored text was already recovered or not there when the tab left: third case NOT reached')
    }
    freeze('CONT'); await start; await q.sleep(20000); kept('tab left early'); verdict('tab left early', await texts('tab left early'), 'SECOND', 'MAINTEXT', 'EARLY')
    await restart('after the early move'); verdict('after a restart', await texts('after a restart'), 'SECOND', 'MAINTEXT', 'EARLY'); await later('EARLY')
  }
  log(`on disk ${JSON.stringify(q.wsl('-d', 'qarun', '-u', 'u', '--', 'cat', `${cw}/a.txt`))} (must be the file as committed)`); await kill()
}
