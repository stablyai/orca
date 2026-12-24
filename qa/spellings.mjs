// a project inside the distro with worktrees on C:, over restarts and a move: is each worktree kept under one name?
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
const { step, log, js, guest } = q, C = 'C:\\trees8', L = '/mnt/c/trees8'
export const state = () => js(`const s=g();const K=o=>Object.entries(o||{}).filter(([k,v])=>/trees8/.test(k)&&(Array.isArray(v)?v.length:v)).map(([k,v])=>[k.replace(/^.*?::/,''),Array.isArray(v)?v.map(t=>(t.contentType||t.type||'tab')+':'+String(t.label||t.title||t.relativePath||'').slice(0,24)):1]);return {active:s.activeWorktreeId?.replace(/^.*?::/,''),listed:Object.values(s.worktreesByRepo).flat().filter(w=>/trees8/.test(w.path)).map(w=>[w.path,w.displayName]),unified:K(s.unifiedTabsByWorktree),terminals:K(s.tabsByWorktree),browsers:K(s.browserTabsByWorktree),files:(s.openFiles||[]).filter(f=>/trees8/.test(f.filePath)).map(f=>[f.worktreeId.replace(/^.*?::/,''),f.filePath]),drafts:Object.entries(s.editorDrafts||{}).filter(([k])=>/trees8/.test(decodeURIComponent(k))).map(([k,v])=>[decodeURIComponent(k).slice(-40),String(v).slice(0,40)])}`)
export const show = (t) => step(t, async () => { const a = await state(); return typeof a === 'string' ? a : '\n' + Object.entries(a).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`).join('\n') }, 5000)
export function saved(tag) { // how often each name is in each saved file (raw bytes, so old pages count too)
  const o = []; for (const f of q.stateFiles(tag)) { let t; try { t = readFileSync(f, 'latin1') } catch { continue } const b = t.split('::C:\\\\trees8').length - 1, w = t.split('::C:/trees8').length - 1; if (b + w) o.push(`${f.split(/[\\/]/).slice(-2).join('/')}: C:\\=${b} C:/=${w}`) }
  return 'SAVED NAMES ' + (o.join(' ; ') || 'none') + '\n' + rows(tag)
}
export function keys(tag) { // which saved parts are kept under which name, with their number of entries
  const o = []; for (const f of q.stateFiles(tag).filter((f) => /profile-state\.(sqlite|db)$/.test(f))) try { const db = new DatabaseSync(f, { readOnly: true }); for (const r of db.prepare('select * from profile_state_document_parts').iterate()) { const v = Object.values(r).map((x) => x instanceof Uint8Array ? Buffer.from(x).toString('utf8') : String(x)), k = v.find((x) => /^\[.*trees8/.test(x)); if (!k) continue; const p = v.at(-1).length > 20 || v.at(-1)[0] === '[' ? v.at(-1) : ''; let n = ''; try { const j = JSON.parse(v.find((x) => x !== k && /^[[{]/.test(x)) ?? 'null'); n = Array.isArray(j) ? j.length : j ? 1 : '' } catch {} o.push(`  ${/C:\//.test(k) ? 'C:/ ' : 'C:\\ '} ${v[0]} ${k.replace(/[0-9a-f-]{36}::/, '')} ${n}`) } db.close() } catch (e) { o.push(String(e).slice(0, 90)) }
  return o.sort().join('\n')
}
export function rows(tag) { // the live database rows
  const o = []; for (const f of q.stateFiles(tag).filter((f) => /\.(sqlite|db)$/.test(f))) { try { const db = new DatabaseSync(f, { readOnly: true }); for (const { name } of db.prepare("select name from sqlite_master where type='table'").all()) { const n = { b: 0, w: 0, d: 0 }; for (const r of db.prepare(`select * from "${name}"`).iterate()) { const t = Object.values(r).map((v) => v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : String(v)).join('|'); n.b += t.split(/::C:\\+trees/).length - 1; n.w += t.split('::C:/trees').length - 1; n.d += t.split('DRAFT-').length - 1 } if (n.b + n.w + n.d) o.push(`  ${f.split(/[\\/]/).pop()}.${name}: C:\\ ${n.b}, C:/ ${n.w}, drafts ${n.d}`) } db.close() } catch (e) { o.push(`  ${f.split(/[\\/]/).pop()}: ${String(e).slice(0, 90)}`) } }
  return o.join('\n')
}
export const select = (p) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p.replace(/\\\\/g,'/').toLowerCase());if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(7000);return w.id`, { p })
export const key = async (name, vk) => js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);if(!t)return 'no terminal';t.focus();t.dispatchEvent(new KeyboardEvent('keydown',{key:A.name,code:A.name,keyCode:A.vk,which:A.vk,bubbles:true,cancelable:true}));await zz(1200);return 'sent'`, { name, vk })
export const stop = () => step('kill the app after 6 s (an unsaved edit makes quitting ask)', async () => { await q.sleep(6000); return (await q.killApp()).slice(0, 60) })
export async function run({ tag = 'sp', w = 'w8', restarts = 2 } = {}) {
  app(); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'trees8', 'wtapp wtgit', ''))
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics)
  await step('add project, show its other worktrees, rename wtapp', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2000);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1000);await g().fetchWorktrees(r.id);await zz(2000);const w=g().worktreesByRepo[r.id].find(w=>/wtapp/.test(w.path));if(w)await g().updateWorktreeMeta(w.id,{displayName:'My app work',comment:'keep me'});await zz(1000);return g().worktreesByRepo[r.id].map(w=>[w.path,w.displayName])`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw` }))
  const W = { wtapp: `${C}\\wtapp`, wtgit: `${C}\\wtgit` }, linux = (n) => `${L}/${n}`
  for (const n of ['wtapp', 'wtgit']) {
    const id = await step('open ' + n, () => select(W[n]))
    await step('type a command in its terminal', async () => { await key('Escape', 27); await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`); await q.type(`echo hist-${n}`); return key('Enter', 13) })
    await step('file and browser tab', () => js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);if(A.n==='wtapp'){g().createBrowserTab(A.id,'about:blank');await zz(1500);await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(1500)}return 1`, { id, f: W[n] + '\\a.txt', n }))
    if (n === 'wtapp') { log(await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`))); await q.type('DRAFT-8 ') }
  }
  await show('BEFORE'); await q.shot('before'); await stop(); log(saved(tag))
  for (let i = 1; i <= restarts; i++) {
    await step(`start ${i}`, () => q.startApp(tag)); await q.sleep(12000); await show(`AFTER START ${i}`); log(saved(tag)); await q.shot(`start-${i}`)
    if (i === restarts) for (const n of ['wtapp', 'wtgit']) { await step('open ' + n, () => select(W[n])); await step('new terminal, up arrow', async () => { const r = await js(`const t=g().tabsByWorktree[g().activeWorktreeId]?.[0];if(t)g().setActiveTab?.(t.id);await zz(2500);return t?.title`); return [r, await key('ArrowUp', 38)] }); await q.shot(`history-${n}`) }
    if (i < restarts) { await stop(); log(saved(tag)) }
  }
  await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(6000); await show('AFTER MOVE'); await q.shot('moved')
  for (const n of ['wtapp', 'wtgit']) { await step(`open ${linux(n)}`, () => select(linux(n))); await q.shot(`moved-${n}`) }
  await stop(); log(saved(tag)); await step('start after the move', () => q.startApp(tag)); await q.sleep(15000); await show('AFTER MOVE AND START'); log(q.sh('pwsh', ['-NoProfile', '-Command', `Get-Content '${W.wtapp}\\a.txt'`])); await step('kill', () => q.killApp().then((r) => r.slice(0, 60))); process.exit(0)
}
