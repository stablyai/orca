// #79566: unsaved text of a moved folder workspace (own window, back, restart), and a real chat in a folder on a mapped letter. The agent is a stand-in
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app, map } from './repoint.mjs'
import { linuxAgent } from './paired.mjs'
import { record } from './kept-project-chats.mjs'
import { confirm, folder } from './kept-folder-chats.mjs'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 1500) => JSON.stringify(x)?.slice(0, n)
const STRIP = `[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.offsetParent).map(e=>e.innerText.trim().replace(/\\n+/g,' ').slice(0,60))`
const VIEW = `[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`
const SEE = `return {active:g().activeWorktreeId,strip:${STRIP},editor:${VIEW}?.innerText.slice(0,200)??null,drafts:Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).slice(-50),v]),files:(g().openFiles||[]).map(f=>[f.filePath.slice(-40),f.isDirty]),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,200))}`
/** clicks every note tab in every window and reads what the editor then shows */
async function see(t, tag) {
  const keys = (await q.eachWindow('return 1')).map((x) => x[0]), out = []
  for (const k of keys) { const W = await q.win(k); if (!W) continue
    const n = await W.ev(`return [...document.querySelectorAll('[data-tab-id]')].filter(e=>e.offsetParent&&/note|recovered/.test(e.innerText)).length`), texts = []
    for (let i = 0; i < n; i++) { const p = await W.ev(`const e=[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.offsetParent&&/note|recovered/.test(e.innerText))[A.i];if(!e)return null;e.scrollIntoView({inline:'nearest'});const r=e.getBoundingClientRect();return [r.x+Math.min(40,r.width/3),r.y+r.height/2,e.innerText.trim()]`, { i }); if (!Array.isArray(p)) continue; await W.clickAt(p); await q.sleep(2500); texts.push([p[2], await W.ev(`return ${VIEW}?.innerText??null`)]) }
    log(`${t}: WINDOW ${String(k).slice(0, 8)} ${short(await W.ev(SEE), 3000)}`); out.push([String(k).slice(0, 8), texts])
    const s = await W.send('Page.captureScreenshot', { format: 'png' }); if (s?.result?.data) writeFileSync(join(q.out, `${tag}-${t.replace(/\W+/g, '-')}-${String(k).slice(0, 8)}.png`), Buffer.from(s.result.data, 'base64')); W.close() }
  const all = out.flatMap((x) => x[1]); log(`RESULT ${t}: text open ${all.filter((x) => /DRAFT-FOLDER/.test(x[1] || '')).length} times, recovered copies ${all.filter((x) => /recovered/.test(x[0])).length} | ${short(out)}`)
  const con = await record().catch(() => []); if (con.length) log(`CONSOLE until ${t}\n` + con.slice(-40).join('\n'))
}
async function pop() {
  const card = await js(`const e=document.querySelector('[data-worktree-id="'+g().activeWorktreeId+'"]')||[...document.querySelectorAll('[data-worktree-id]')].find(e=>/fwx/.test(e.innerText));if(!e)return null;e.scrollIntoView({block:'nearest'});const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`); if (!Array.isArray(card)) return 'NO CARD'
  const W = await q.win(); for (const type of ['mousePressed', 'mouseReleased']) await W.send('Input.dispatchMouseEvent', { type, x: card[0], y: card[1], button: 'right', clickCount: 1 }); W.close(); await q.sleep(1500)
  const c = await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&/New Window/.test(e.innerText.trim()))`)); await q.sleep(15000); return c
}
const unpop = async () => { const r = await q.mainJs(`const W=require('electron').BrowserWindow.getAllWindows();const w=W.find(w=>w.id===Math.max(...W.map(x=>x.id)));if(W.length<2)return 'only one';w.close();return w.id`); await q.sleep(9000); return r }
async function setup(tag, w, F) {
  q.hold('qarun'); log('stand-in agent ' + q.buildAgent()); linuxAgent(); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); if (/^R:/.test(F)) map.net('\\\\wsl.localhost\\qarun')
  await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
  await step('project and folder workspace', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);await g().createProjectGroup('grp','local');await zz(1500);const grp=g().projectGroups.find(x=>x.name==='grp');await g().moveProjectToGroup(g().repos.find(x=>x.id===r.id),grp.id);await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await zz(1500);const f=await window.api.folderWorkspaces.create({projectGroupId:grp.id,name:'fwx',folderPath:A.f}).catch(e=>String(e.message));await zz(3000);return [r.path,f,g().folderWorkspaces.map(f=>[f.name,f.folderPath])]`, { p: F + '\\in', f: F }))
  await step('open it', () => folder())
}
const wrap = async (name, f) => { app(); const id = Date.now().toString(36).slice(-4); log(`##### ${name}`); try { await f('ft' + id, 'g' + id) } catch (e) { log('CASE THREW ' + e.stack) } try { await q.killApp() } catch {} map.none('R'); process.exit(0) }
export const text = () => wrap('text', async (tag, w) => {
  const F = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\grp`; await setup(tag, w, F); await step('chat', () => q.newChat('turn-1 edit-1'), 500); await q.esc()
  await step('unsaved text', async () => { await js(`await g().openFile({filePath:A.f,relativePath:'note.txt',worktreeId:g().activeWorktreeId,language:'plaintext',mode:'edit'});await zz(3500);return 1`, { f: F + '\\note.txt' }); const c = await q.click(q.rect(VIEW)); await q.sleep(500); return [c, await q.type('DRAFT-FOLDER ')] }); await q.sleep(4000); await see('before the move', tag)
  await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(8000); await step('open the folder', () => folder()); await see('after the move', tag)
  const again = async (t) => { await q.sleep(6000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await q.sleep(2000); await step('start again', () => q.startApp(tag, OFF)); await q.sleep(20000); log('windows ' + short(await q.eachWindow('return g().activeWorktreeId'))); if ((await q.eachWindow('return 1')).length < 2) await step('open the folder', () => folder()); await see(t, tag) }
  await again('after a restart'); log('to its own window ' + await pop()); await see('in its own window', tag); log('its window closed ' + await unpop()); await step('open the folder', () => folder()); await see('back in the main window', tag)
  await again('restart after it came back'); log('to its own window again ' + await pop()); await see('in its own window again', tag); await again('restart while in its own window'); if ((await q.eachWindow('return 1')).length > 1) { log('its window closed ' + await unpop()); await step('open the folder', () => folder()); await see('back after that restart', tag) }
  log('on disk ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'cat', `/home/u/${w}/grp/note.txt`))
})
const TURNS = `[...new Set(document.body.innerText.match(/(turn-1 edit-\\d+|Finished turn-1[^\\n]*)/g)||[])]`
export const mapped = () => wrap('mapped', async (tag, w) => {
  await setup(tag, w, `R:\\home\\u\\${w}\\grp`); let ok = false; for (let i = 0; i < 3 && !ok; i++) { const r = await step('new chat', () => q.newChat('turn-1 edit-1'), 900); ok = !/NOCARD|NOCHAT/.test(JSON.stringify(r)); if (!ok) { await q.shot(tag + '-nocard' + i); await q.esc(); await q.sleep(4000) } }
  await step('second message', () => q.say('turn-1 edit-2', 9000), 900); await q.shot(tag + '-chat'); const before = await js(`return {turns:${TURNS},strip:${STRIP},text:document.body.innerText.slice(-600)}`); log('RESULT chat before the move ' + short(before, 2500)); if (!/Finished turn-1/.test(JSON.stringify(before))) return log('RESULT the chat did not answer, step stopped')
  const id = await js(`return g().unifiedTabsByWorktree[g().activeWorktreeId].filter(t=>t.contentType==='agent-session').at(-1).id`); await step('add host', () => q.addHost('qarun'), 300); const m = await step('move', () => q.moveAll('qarun'), 3000); await q.leaveSettings(); await q.sleep(8000); const f = await js(`return g().folderWorkspaces.map(f=>[f.name,f.folderPath,f.executionHostId||'local'])`); log('RESULT folder after the move ' + short(f)); await q.shot(tag + '-moved'); if (!/runtime:/.test(JSON.stringify(f))) return log('RESULT the folder did not move, step stopped; dialog: ' + short(m, 3000))
  await step('open the folder', () => folder()); const tab = `const e=[...document.querySelectorAll('[data-tab-id]')].find(e=>e.offsetParent&&e.getAttribute('data-tab-id')===${JSON.stringify(id)});if(!e)return ${STRIP};e.scrollIntoView({inline:'nearest'});const r=e.getBoundingClientRect();return [r.x+Math.min(40,r.width/3),r.y+r.height/2]`
  log('tab clicked ' + await q.click(tab)); await q.sleep(6000); await q.shot(tag + '-from-tab'); log('RESULT opened from the tab bar ' + short(await js(`return {turns:${TURNS},cantFind:/can.t find this chat/i.test(document.body.innerText),strip:${STRIP}}`)))
  await q.click(`const e=[...document.querySelectorAll('[data-tab-id]')].find(e=>e.offsetParent&&e.getAttribute('data-tab-id')!==${JSON.stringify(id)});if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`); await q.sleep(2000)
  log('RESULT opened from the list ' + short(await q.openMoved('fwx', 0))); log('RESULT all turns shown from the list ' + short(await js(`return ${TURNS}`))); await q.shot(tag + '-from-list'); log('RESULT next message ' + short(await q.say('turn-1 edit-3', 9000))); await q.shot(tag + '-next'); await step('open the folder', () => folder())
  await q.click(tab); await q.sleep(2000); const W = await q.win(), p = await W.ev(tab); if (Array.isArray(p) && typeof p[0] === 'number') { for (const type of ['mousePressed', 'mouseReleased']) await W.send('Input.dispatchMouseEvent', { type, x: p[0], y: p[1], button: 'right', clickCount: 1 }); await q.sleep(1200); log('close ' + await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&/^Close(\\s|$)/.test(e.innerText.trim()))`))); await q.sleep(1500); log('confirm ' + await confirm(W)) } else log('SETUP: no tab to close ' + short(p)); W.close()
  log('RESULT after the close ' + short(await js(`return ${STRIP}`)) + ' ' + short(await q.moved())); await q.sleep(6000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await q.sleep(2000); await step('start again', () => q.startApp(tag, OFF)); await q.sleep(20000); await step('open the folder', () => folder()); await q.shot(tag + '-restarted'); log(`RESULT after the restart the chat's tab is ${JSON.stringify(await js(`return !!document.querySelector('[data-tab-id="'+A.id+'"]')`, { id })) === 'true' ? 'BACK' : 'away'} ` + short(await js(`return ${STRIP}`)) + ' ' + short(await q.moved()))
  log('AGENT\n' + q.agentLogAll().slice(-12).map((l) => l.slice(0, 260)).join('\n'))
})
