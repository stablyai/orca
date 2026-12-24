// is an unsaved edit still there after a move: main checkout in the distro, and worktrees on C: with and without a new name
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
const { step, log, js, guest } = q
const norm = (p) => p.replace(/\\/g, '/').toLowerCase()
// every saved entry of the test file, in every table and partition, plus any other place that holds the text
export function saved(tag, dirs) {
  const o = [], hit = (p) => typeof p === 'string' && dirs.some((d) => p.replace(/\\/g, '/').toLowerCase().includes(d))
  for (const f of q.stateFiles(tag).filter((f) => /\.(sqlite|db|json)$/.test(f))) {
    const file = f.split(/[\\/]/).slice(-2).join('/'), walk = (x, p) => { if (Array.isArray(x)) return x.forEach((v, i) => walk(v, [...p, i])); if (typeof x === 'string') { if (x.includes('DRAFT-')) o.push(`TEXT ${p.join(' > ').slice(-420)} = ${JSON.stringify(x.slice(0, 40))}`); else if (/^[[{]/.test(x)) try { walk(JSON.parse(x), p) } catch {} return } if (!x || typeof x !== 'object') return; if (hit(x.filePath)) o.push(`ENTRY ${p.join(' > ').slice(-420)} | filePath=${x.filePath} | runtimeEnvironmentId=${x.runtimeEnvironmentId ?? '-'} | worktreeId=${x.worktreeId ?? '-'} | dirtyDraftContent=${x.dirtyDraftContent === undefined ? 'NO' : JSON.stringify(x.dirtyDraftContent.slice(0, 40)) + (x.dirtyDraftContent.length > 40 ? ` (${x.dirtyDraftContent.length} chars, ends ${JSON.stringify(x.dirtyDraftContent.slice(-14))})` : '')} | signature=${x.lastKnownDiskSignature ? 'yes' : 'no'}`); for (const [k, v] of Object.entries(x)) walk(v, [...p, k]) }
    try {
      if (/json$/.test(f)) { const t = readFileSync(f, 'utf8'); if (/a\.txt|DRAFT-/.test(t)) walk(JSON.parse(t), [file]); continue }
      const db = new DatabaseSync(f, { readOnly: true }); for (const { name } of db.prepare("select name from sqlite_master where type='table'").all()) for (const r of db.prepare(`select * from "${name}"`).iterate()) { const cells = Object.entries(r).map(([k, v]) => [k, v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : v]), id = cells.filter(([, v]) => typeof v === 'string' && v.length < 130).map(([, v]) => v).join(' , '); for (const [k, v] of cells) if (typeof v === 'string' && /a\.txt|DRAFT-/.test(v)) { try { walk(JSON.parse(v), [`${name}[${id}].${k}`]) } catch { o.push(`TEXT(raw) ${name}[${id}].${k}: ${v.slice(0, 160)}`) } } } db.close()
    } catch (e) { o.push(`${file}: ${String(e).slice(0, 120)}`) }
  }
  return o.join('\n') || 'none'
}
const drafts = () => js(`return {drafts:Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).slice(-70),String(v).slice(0,40)]),open:(g().openFiles||[]).map(f=>[f.filePath,f.isDirty,f.worktreeId.replace(/^.*?::/,'')])}`)
export const openIt = (p) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p);if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(7000);const t=(g().unifiedTabsByWorktree[w.id]||[]).find(t=>t.contentType==='editor');return {id:w.id,path:w.path,tab:t?.label,tabId:t?.id}`, { p: norm(p) })
export const text = () => js(`return [...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText)`)
export async function run(tag = 'dr', w = 'w10', T = 'trees10', quick = false, ord = false) {
  const dirs = [`/${w}/`, `/${T}/`], rows = (t) => log(`STATE ROWS ${t}\n${saved(tag, dirs)}`), born = (t) => step(`window load time, ${t}`, () => js('return new Date(performance.timeOrigin).toISOString()'))
  app(); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, T, 'one two', '')); if (ord) log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', '-C', `/home/u/${w}/cw`, 'worktree', 'add', '-q', '-b', 'ord', `/home/u/${w}/ord`))
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\`, P = [['cw', U + 'cw', `/home/u/${w}/cw`], ['one', `C:\\${T}\\one`, `/mnt/c/${T}/one`], ['two', `C:\\${T}\\two`, `/mnt/c/${T}/two`], ...(ord ? [['ord', U + 'ord', `/home/u/${w}/ord`]] : [])]
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(1500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: U + 'cw' }))
  if (quick) await step('add host', () => q.addHost('qarun'), 300)
  for (const [n, p] of P) {
    const a = await step('open ' + n, () => openIt(p)); await step('file tab', () => js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return 1`, { f: a.path + '\\a.txt', id: a.id }))
    await step('type ' + n, async () => { const c = await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)); await q.type(`DRAFT-${n} `); return [c, await text()] })
    if (n === 'two') await step('rename', () => js(`return await g().updateWorktreeMeta(A.id,{displayName:'Named'})`, { id: a.id }))
  }
  if (!quick) {
    let n = 0; for (; n < 30; n++) { const t = saved(tag, dirs); if (P.every(([k]) => t.includes(`DRAFT-${k}`))) break; await q.sleep(2000) } log(`all edits on disk after about ${n * 2} s more: ${n < 30}`); rows('before the move')
    await step('add host', () => q.addHost('qarun'), 300)
  }
  log('right before the move ' + JSON.stringify(await drafts())); await born('before the move')
  await step('move', () => q.moveAll('qarun'), 2500); await born('after the move'); rows('right after the move'); await q.leaveSettings(); await q.sleep(8000)
  log('after the move, nothing opened yet ' + JSON.stringify((await drafts()).drafts)); rows('8 s after the move')
  for (const [n, , l] of P) { await step('open ' + l, () => openIt(l)); await step('click its file tab', async () => { const c = await q.click(`const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt|Editor/.test(e.innerText));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`); await q.sleep(5000); return [c, await text()] }); await q.shot('moved-' + n) }
  if (ord) { await step('type in the moved ord tab', async () => { const c = await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)); await q.type('SECOND '); return [c, await text()] }); await q.sleep(8000); rows('after typing SECOND in the moved ord tab') }
  log('after opening ' + JSON.stringify((await drafts()).drafts)); await step('kill', async () => { await q.sleep(5000); return (await q.killApp()).slice(0, 60) }); rows('after opening the files and quitting')
  await step('restart', () => q.startApp(tag)); await q.sleep(12000); log('after a restart ' + JSON.stringify((await drafts()).drafts)); rows('after a restart')
  for (const [n, , l] of P) { await step('open ' + l, () => openIt(l)); await step('text', text); await q.shot('restarted-' + n) }
  await step('kill', () => q.killApp().then((r) => r.slice(0, 40))); process.exit(0)
}
