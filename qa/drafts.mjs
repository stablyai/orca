// is an unsaved edit still there after a move: main checkout in the distro, and worktrees on C: with and without a new name
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
const { step, log, js, guest } = q
const norm = (p) => p.replace(/\\/g, '/').toLowerCase()
function saved(tag) { // where each unsaved text sits in the saved state
  const o = []; for (const f of q.stateFiles(tag)) { let t; try { t = readFileSync(f, 'latin1') } catch { continue } const h = [...new Set(t.match(/DRAFT-\w+/g) || [])]; if (h.length) o.push(`${f.split(/[\\/]/).slice(-2).join('/')} (raw): ${h}`) }
  for (const f of q.stateFiles(tag).filter((f) => /\.(sqlite|db)$/.test(f))) try { const db = new DatabaseSync(f, { readOnly: true }); for (const { name } of db.prepare("select name from sqlite_master where type='table'").all()) for (const r of db.prepare(`select * from "${name}"`).iterate()) for (const [k, v] of Object.entries(r)) { const t = v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : String(v); if (!t.includes('DRAFT-')) continue; const find = (x, p) => { if (typeof x === 'string') { if (x.includes('DRAFT-')) o.push(`${name}.${k} > ${p.join(' > ').slice(-330)}`) } else if (x && typeof x === 'object') for (const [a, b] of Object.entries(x)) find(b, [...p, a + (b?.filePath ? `(${b.filePath})` : '')]) }; const id = Object.values(r).filter((y) => typeof y === 'string' && y.length < 120).join(','); try { find(JSON.parse(t), [id]) } catch { o.push(`${name}.${k} [${id}] text: ${t.match(/.{0,150}DRAFT-\w+/s)?.[0]}`) } } db.close() } catch (e) { o.push(String(e).slice(0, 120)) }
  return 'SAVED DRAFTS\n' + (o.join('\n') || 'none')
}
const drafts = () => js(`return {drafts:Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).slice(-70),String(v).slice(0,40)]),open:(g().openFiles||[]).map(f=>[f.filePath,f.isDirty,f.worktreeId.replace(/^.*?::/,'')])}`)
const openIt = (p) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p);if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(7000);const t=(g().unifiedTabsByWorktree[w.id]||[]).find(t=>t.contentType==='editor');return {id:w.id,path:w.path,tab:t?.label,tabId:t?.id}`, { p: norm(p) })
const text = () => js(`return [...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText)`)
export async function run(tag = 'dr', w = 'w10', T = 'trees10') {
  app(); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, T, 'one two', ''))
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\`, P = [['cw', U + 'cw', `/home/u/${w}/cw`], ['one', `C:\\${T}\\one`, `/mnt/c/${T}/one`], ['two', `C:\\${T}\\two`, `/mnt/c/${T}/two`]]
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(1500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: U + 'cw' }))
  for (const [n, p] of P) {
    const a = await step('open ' + n, () => openIt(p)); await step('file tab', () => js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return 1`, { f: a.path + '\\a.txt', id: a.id }))
    await step('type ' + n, async () => { const c = await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)); await q.type(`DRAFT-${n} `); return [c, await text()] })
    if (n === 'two') await step('rename', () => js(`return await g().updateWorktreeMeta(A.id,{displayName:'Named'})`, { id: a.id }))
  }
  await q.sleep(8000); log('before ' + JSON.stringify(await drafts())); log(saved(tag))
  await step('add host', () => q.addHost('qarun'), 300)
  await step('open Move projects', () => js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(2500);const b0=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions for qarun'));b0.dispatchEvent(new PointerEvent('pointerdown',e0));b0.dispatchEvent(new PointerEvent('pointerup',e0));if(!document.querySelector('[role=menu]'))b0.click();await zz(900);pd([...document.querySelectorAll('[role=menuitem]')].find(x=>/^Move projects/.test(x.innerText)));await zz(9000);return [...document.querySelectorAll('[role=dialog]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`), 1800)
  await q.shot('dialog'); await q.esc(); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(8000)
  log('after the move, nothing opened yet ' + JSON.stringify(await drafts())); log(saved(tag))
  for (const [n, , l] of P) { await step('open ' + l, () => openIt(l)); await step('click its file tab', async () => { const c = await q.click(`const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt|Editor/.test(e.innerText));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`); await q.sleep(5000); return [c, await text()] }); await q.shot('moved-' + n) }
  log('after opening ' + JSON.stringify(await drafts())); await step('kill', async () => { await q.sleep(5000); return (await q.killApp()).slice(0, 60) }); log(saved(tag)); process.exit(0)
}
