// does a released version lose an unsaved edit in a move? one file in the main checkout inside the distro
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt, saved, text } from './drafts.mjs'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, guest } = q
const M = 'DRAFT-cw', M2 = 'SECOND'
// every file of the profile that holds the text, whatever its format
function holders(tag) {
  const o = [], walk = (d) => { let l; try { l = readdirSync(d, { withFileTypes: true }) } catch (e) { o.push(`UNREAD ${d} ${e.code}`); return } for (const e of l) { const f = join(d, e.name); if (e.isDirectory()) { walk(f); continue } try { const s = statSync(f); if (s.size > 3e8) { o.push(`TOO BIG ${f} ${s.size}`); continue } const b = readFileSync(f), h = [M, M2].map((t) => [t, b.includes(t) || b.includes(Buffer.from(t, 'utf16le'))]).filter(([, y]) => y).map(([t]) => t); if (h.length && !/orcad-artifacts/.test(f)) o.push(`HOLDS ${h.join('+')} ${f.slice(q.tmp.length)} ${s.size} bytes, changed ${s.mtime.toISOString().slice(11, 19)}`) } catch (x) { if (/a\.txt|profile-state|overlay|session/i.test(f)) o.push(`UNREAD ${f} ${x.code}`) } } }
  walk(join(q.tmp, `home-${tag}`)); walk(join(q.tmp, `ud-${tag}`)); return o.join('\n') || 'none'
}
const overlay = (tag) => q.stateFiles(tag).filter((f) => /remote-server-desktop-overlay\.json$/.test(f)).map((f) => `${f.slice(q.tmp.length)}: ${readFileSync(f, 'utf8').slice(0, 6000)}`).join('\n') || 'no such file'
const find = '[...document.querySelectorAll(".monaco-editor .view-lines")].find(e=>e.offsetParent)'
const live = () => js(`return {active:g().activeWorktreeId?.replace(/^.*?::/,''),stranded:g().strandedEditorDrafts,drafts:Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).slice(-60),v.slice(0,60)]),open:(g().openFiles||[]).map(f=>[f.filePath,f.isDirty]),editors:[...document.querySelectorAll('.monaco-editor .view-lines')].map(e=>[!!e.offsetParent,e.innerText.slice(0,60)]),recovered:(document.body.innerText.match(/[^\\n]*(ecovered|nsaved)[^\\n]*/g)||[]).slice(0,4)}`)
const disk = (tag, w) => { log(`ROWS\n${saved(tag, [`/${w}/`])}`); log(`OVERLAY ${overlay(tag)}`); log(`FILES IN THE PROFILE\n${holders(tag)}`); log('FILES IN THE DISTRO ' + (q.wsl('-d', 'qarun', '-u', 'u', '--', 'grep', '-rla', '--exclude-dir=.orca-remote', '-e', M, '-e', M2, '/home/u') || 'none')); log('a.txt on disk: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'cat', `/home/u/${w}/cw/a.txt`)) }
const rec = async (t, tag, w) => { log(`=== ${t}`); log('WINDOW ' + JSON.stringify(await live())); await q.shot(`${tag}-${t.replace(/\W+/g, '-')}`); disk(tag, w) }
const clickFile = () => step('open its file tab', async () => { const c = await q.click(`const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt|Editor/.test(e.innerText));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`); await q.sleep(3000); return [c, await text()] })
const home = () => step('leave on Home', () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>/orca[\\\\/]projects[\\\\/]Home/.test(w.path))||g().allWorktrees?.().find(w=>/Home/.test(w.path));if(!w)return 'NO HOME';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(3000);return w.path`))
const wsl = (on) => step(`WSL hosts setting ${on}`, () => q.setBridge(on))
export const moveRecords = (tag) => q.stateFiles(tag).filter((f) => /orchestrator.*\.json$|cutover.*\.json$/i.test(f)).map((f) => { const t = readFileSync(f, 'utf8'); return `${f.split(/[\\/]/).slice(-2).join('/')}: ${(t.match(/"(phase|kind|initiator|trigger|outcome)":\s*"[^"]*"/g) || []).join(' ').slice(0, 300)}` }).join('\n') || 'none'
// an unpackaged build never moves on its own: the QA switch allows it, but only for a prerelease version number
export const asPrerelease = () => { const f = join(q.root, 'package.json'), t = readFileSync(f, 'utf8'), v = JSON.parse(t).version; if (!v.includes('-')) writeFileSync(f, t.replace(`"version": "${v}"`, `"version": "${v}-rc.1"`)); log(`version in package.json: ${v} -> ${JSON.parse(readFileSync(f, 'utf8')).version}, ORCA_QA_WSL_AUTO_MOVE_STAGE2=on`) }
// the hidden window and the idle runner count as "away"; only what the presence check reads is replaced, until the edit is made
export const presence = (on) => q.mainJs(`const e=require('electron');const W=e.BrowserWindow.getAllWindows();if(${on}){e.powerMonitor.getSystemIdleTime=()=>0;for(const w of W)w.isVisible=()=>true}else{delete e.powerMonitor.getSystemIdleTime;for(const w of W)delete w.isVisible}return [e.powerMonitor.getSystemIdleTime(),W.map(w=>w.isVisible())]`)
// mode: manual (host connected, user presses Move) | auto (host never connected before) | auto-known (host connected in an earlier start)
export async function one(mode, tag, w) {
  log(`##### ${mode}, app ${q.sh('git', ['rev-parse', 'HEAD'])}`)
  const P = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, L = `/home/u/${w}/cw`, off = { ORCA_WSL_MOVE_AUTO: '0' }, on = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }
  if (mode !== 'manual') asPrerelease()
  log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', ''))
  await step('start app', () => q.startApp(tag, off)); await step('settings', q.basics)
  if (mode === 'auto') { await wsl(true); await step('quit', () => q.quitApp()); await step('start with WSL hosts on, automatic moves allowed', () => q.startApp(tag, on)); await step('user counted as present', () => presence(true)) }
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P }))
  if (mode !== 'auto') await step('add host', () => q.addHost('qarun'), 300)
  const a = await step('open it', () => openIt(P)); await step('file tab', () => js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return 1`, { f: P + '\\a.txt', id: a.id }))
  await step('type', async () => { const c = await q.click(q.rect(find)); await q.type(M + ' '); return [c, await text()] }); await q.sleep(8000)
  if (mode === 'auto-known') { await wsl(false); await step('quit', async () => (await q.quitApp())); disk(tag, w); await step('start again, automatic moves allowed', () => q.startApp(tag, on)); await q.sleep(6000); await rec('before the move, restarted', tag, w) }
  else { await home(); await rec('before the move', tag, w) }
  const born = await js('return performance.timeOrigin')
  if (mode === 'manual') await step('move by hand', () => q.moveAll('qarun'), 1500)
  else {
    if (mode === 'auto') await step('user counted as away', () => presence(false)); else await wsl(true); await q.sleep(62000); log('open the project again'); await openIt(P).catch(() => {}); const t = Date.now(); let done = false, asked = false
    while (Date.now() - t < 420000 && !done) { await q.sleep(4000); try { done = await js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.p)&&performance.timeOrigin!==A.b`, { p: L, b: born }) } catch {} if (!done && !asked && Date.now() - t > 60000) { asked = true; try { log('60 s without a move, open Home and the project again'); await home(); await openIt(P) } catch {} } }
    log(`${JSON.stringify(await q.mainJs(`const e=require('electron');return {idle:e.powerMonitor.getSystemIdleTime(),win:e.BrowserWindow.getAllWindows().map(w=>[w.isVisible(),w.isMinimized()])}`).catch(String))} automatic move ${done ? 'done' : 'NOT SEEN'} after ${Math.round((Date.now() - t) / 1000)} s`)
  }
  if (mode !== 'manual' && !(await js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.p)`, { p: L }))) { log('NO MOVE, case stopped'); log('MOVE RECORDS\n' + moveRecords(tag)); return void await step('kill', () => q.killApp().then((r) => r.slice(0, 40))) }
  log(`window reloaded: ${(await js('return performance.timeOrigin')) !== born}`); log('MOVE RECORDS\n' + moveRecords(tag)); if (mode === 'manual') await q.leaveSettings()
  await rec('after the move, no tab opened by me', tag, w)
  await step('open the workspace', () => openIt(L)); await clickFile(); await rec('after opening the tab', tag, w); await q.sleep(12000); await rec('15 s later', tag, w)
  await step('quit', async () => (await q.quitApp())); disk(tag, w)
  await step('restart', () => q.startApp(tag, off)); await q.sleep(10000); await step('open the workspace', () => openIt(L)); await clickFile(); await rec('after a restart', tag, w)
  await step('type again in the tab', async () => { const c = await q.click(q.rect(find)); await q.type(M2 + ' '); return [c, await text()] }); await q.sleep(8000); await rec('after typing SECOND', tag, w)
  await step('quit', async () => (await q.quitApp())); await step('kill rest', () => q.killApp().then((r) => r.slice(0, 40)))
}
export async function run(...modes) { app(); q.hold('qarun'); let i = 0; for (const m of modes) await one(m, `rel${++i}${m.replace(/\W/g, '')}`, `r${i}${Date.now().toString(36).slice(-5)}`); process.exit(0) }
