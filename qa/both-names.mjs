// one worktree saved under C:\ and C:/ at once, with two different unsaved edits of one file.
// v1.4.322 is not known to write this state, so a copy of a test profile is edited (assembled text is checked against Orca's own hash first).
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { saved } from './drafts.mjs'
import { keys, rows, select, show, stop } from './spellings.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
const { step, log, js, guest } = q, NEW = q.root, OLD = 'D:\\a\\v322', C = 'C:\\trees8', sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex')
const use = (r) => { q.setRoot(r); log(`== build ${r === OLD ? 'v1.4.322' : 'under test'} ${q.sh('git', ['-C', r, 'rev-parse', 'HEAD'])}`) }
const set = (o, p, v) => { if (!p.length) return v; o ??= {}; o[p[0]] = set(o[p[0]], p.slice(1), v); return o }
export function duplicate(tag, names, tabToo = true) {
  const f = q.stateFiles(tag).find((f) => /profile-state\.db$/.test(f)), db = new DatabaseSync(f), D = 'workspaceSession'
  const legacy = db.prepare('select * from profile_state_documents where domain=?').get(D), meta = db.prepare('select * from profile_state_document_parts_meta where domain=?').get(D)
  let v; if (meta && meta.legacy_revision === legacy.revision) { for (const r of db.prepare('select part_key,payload from profile_state_document_parts where domain=? order by ordinal').all(D)) v = set(v, JSON.parse(r.part_key), JSON.parse(r.payload)); const ok = sha(JSON.stringify(v)) === meta.content_hash; log(`saved session read, same hash as Orca's: ${ok}`); if (!ok) throw new Error('hash differs') } else { v = JSON.parse(legacy.payload); log('saved session read from the unsplit row') }
  const did = []
  for (const n of names) {
    const ids = new Map(), re = /(?<!:)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?!::)/g, tail = `::${C}\\${n}`
    const own = []; for (const [k, m] of Object.entries(v)) if (m && typeof m === 'object' && !Array.isArray(m)) for (const [e, x] of Object.entries(m)) if (e.endsWith(tail)) { own.push([k, e]); for (const u of JSON.stringify(x).match(re) ?? []) if (!ids.has(u)) ids.set(u, randomUUID()) }
    for (const m of [v.terminalLayoutsByTabId ?? {}]) for (const [e, x] of Object.entries(m)) if (ids.has(e)) for (const u of JSON.stringify(x).match(re) ?? []) if (!ids.has(u)) ids.set(u, randomUUID())
    const slash = JSON.stringify(tail).slice(1, -1), fp = JSON.stringify(`${C}\\${n}\\a.txt`).slice(1, -1), conv = (x) => { let t = JSON.stringify(x).replaceAll(slash, `::C:/trees8/${n}`).replace(re, (u) => ids.get(u) ?? u); if (tabToo && n === names[1]) t = t.replaceAll(fp, `C:/trees8/${n}/a.txt`); return JSON.parse(t) }
    for (const [k, e] of own) { const c = conv(v[k][e]); if (k === 'openFilesByWorktree') for (const x of c) { if (x.dirtyDraftContent) x.dirtyDraftContent = x.dirtyDraftContent.replace('DRAFT-one', 'DRAFT-two'); if (n === names[1]) x.filePath = x.filePath.replaceAll('\\', '/') } v[k][e.replace(tail, `::C:/trees8/${n}`)] = c; did.push(`${k} ${n}`) }
    for (const [k, m] of Object.entries(v)) if (m && typeof m === 'object' && !Array.isArray(m)) for (const [e, x] of Object.entries(m)) if (ids.has(e)) { m[ids.get(e)] = conv(x); did.push(`${k} (tab of ${n})`) }
  }
  const text = JSON.stringify(v), rev = Number(db.prepare("select value from profile_state_meta where key='revision'").get().value) + 1
  db.exec('begin'); db.prepare("update profile_state_meta set value=? where key='revision'").run(String(rev)); db.prepare('update profile_state_documents set payload=?,revision=?,content_hash=?,updated_at=? where domain=?').run(text, rev, sha(text), Date.now(), D); db.exec('commit; pragma wal_checkpoint(truncate)'); db.close(); log('PLANTED TABS ' + JSON.stringify(Object.entries(v.unifiedTabs).map(([k, l]) => [k.replace(/^.*?::/, ''), l.map((x) => [x.contentType, x.entityId])]))); log('PLANTED ' + JSON.stringify(Object.entries(v.openFilesByWorktree).map(([k, l]) => [k.replace(/^.*?::/, ''), l.map((x) => [x.filePath, x.dirtyDraftContent])]))); return did.length + ' entries copied'
}
// every tab strip entry of the workspace, and the text each file tab shows when clicked
const texts = async (n) => {
  log(`stranded: ${JSON.stringify(await js(`return Object.entries(g().strandedEditorDrafts||{}).map(([k,v])=>[k,v.map(d=>[d.filePath,d.dirtyDraftContent])])`))}`); log(`open files: ${JSON.stringify(await js(`return (g().openFiles||[]).filter(f=>f.worktreeId.replace(/\\\\/g,'/').endsWith('/'+A.n)).map(f=>[f.worktreeId.replace(/^.*?::/,''),f.filePath,f.id?.slice(-60),f.isDirty,f.mode,f.label||f.displayName||f.relativePath])`, { n }))}`)
  const N = await js(`return [...document.querySelectorAll('[role=tab],[data-tab-id]')].filter(e=>e.offsetParent&&e.innerText.trim()).map(e=>e.innerText.trim().slice(0,60))`); log('tabs shown: ' + JSON.stringify(N))
  for (let i = 0; i < Math.min(N.length, 14); i++) { if (!/\.txt|ntitled|ecover|Editor/.test(N[i])) continue; await q.click(`const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].filter(e=>e.offsetParent&&e.innerText.trim())[${i}];if(!e)return null;e.scrollIntoView({block:'nearest',inline:'center'});await zz(400);const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`); await q.sleep(2500); log(`tab ${i} "${N[i]}" shows ${JSON.stringify(await js(`return [...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.slice(0,120))`))}`); await q.shot(`${n}-tab-${i}-${Date.now() % 1e5}`) }
}
const look = async (t, N, P) => { log(`=== ${t}`); await show(t); for (const n of N) { await step(`open ${n}`, () => select(P(n))); await texts(n) } }
// is each of the two different texts on screen in some tab, whatever workspace or name it has
const both = async (N) => { for (const n of N) for (const t of ['DRAFT-one-' + n, 'DRAFT-two-' + n]) log(`FOUND ${t}: ${JSON.stringify(await js(`const s=g(),o=[];for(const [k,v] of Object.entries(s.editorDrafts||{}))if(String(v).includes(A.t)){const f=(s.openFiles||[]).find(f=>f.id===k);o.push(['open tab',f?.filePath,f?.worktreeId?.replace(/^.*?::/,''),f?.isUntitled||false])}for(const [k,v] of Object.entries(s.strandedEditorDrafts||{}))for(const d of v)if(JSON.stringify(d).includes(A.t))o.push(['stranded',k.replace(/^.*?::/,''),d.filePath]);return o.length?o:'NOWHERE IN THE WINDOW'`, { t }))}`) }
const texts2 = (tag) => log('UNSAVED TEXTS SAVED ' + JSON.stringify([...new Set((saved(tag, ['/trees8/']).match(/^TEXT.*/gm) ?? []))]))
const files = (N) => log(q.ps(N.map((n) => `Get-ChildItem '${C}\\${n}\\a*.txt' | % { '${n} ' + $_.Name + ': ' + ((Get-Content -LiteralPath $_.FullName) -join ' / ') }`).join(';')))
export async function run({ tag = 'bn', move = false, w = 'w61', n1 = 'ba', n2 = 'bb', tabToo = true, quit = false, old = false, then = [] } = {}) {
  const N = [n1, n2], here = (n) => `${C}\\${n}`; app(); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'trees8', N.join(' '), ''))
  use(OLD); await step('v1.4.322 start', () => q.startApp(tag)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2000);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await zz(500);await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw` }))
  for (const n of N) { const id = await step('open ' + n, () => select(here(n))); await step('a.txt', () => js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return 1`, { id, f: here(n) + '\\a.txt' })); log(await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`))); await q.type(`DRAFT-one-${n} `); await q.sleep(1500) }
  await show('BEFORE'); await stop(); log('ROWS\n' + rows(tag)); await step('copy of the profile edited: the same worktrees also under C:/, with DRAFT-two', () => duplicate(tag, N, tabToo)); log('KEYS\n' + keys(tag)); await q.sleep(1000)
  use(old ? OLD : NEW); await step('start the build under test', () => q.startApp(tag)); await q.sleep(12000); await look('AFTER START', N, here); await both(N); files(N)
  if (move) { await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 2500); const reopenButton = `[...document.querySelectorAll('[data-sonner-toast] button')].find(b=>/^Reopen$/.test(b.innerText.trim()))`
    if (await js(`return !!${reopenButton}`)) { log('Reopen: ' + await q.click(q.rect(reopenButton))); await q.sleep(8000); await q.shot('after-reopen') } else log('no Reopen message'); await q.leaveSettings(); await q.sleep(6000); await look('AFTER MOVE', N, (n) => `/mnt/c/trees8/${n}`); await both(N) }
  if (quit) {
    const gone = async () => (await Promise.race([js('return 1').catch(() => null), q.sleep(5000)])) !== 1
    // a file with no name yet asks Windows where to save: that dialog is replaced, and its answer is a new file of its own
    log('stand-in for the Windows save dialog: ' + await q.mainJs(`const d=require('electron').dialog;globalThis.__sv=[];const f=(...a)=>{const o=a.at(-1);const p='C:\\\\trees8\\\\asked-'+(globalThis.__sv.length+1)+'.txt';globalThis.__sv.push([o?.title,o?.defaultPath,p]);return p};d.showSaveDialog=async(...a)=>({canceled:false,filePath:f(...a)});d.showSaveDialogSync=(...a)=>f(...a);return 1`))
    log('before quitting'); files(N); await q.mainJs("setTimeout(()=>require('electron').app.quit(),200);return 1").catch(() => {}); await q.sleep(5000)
    let last = ''; for (let i = 1, idle = 0; i <= 12 && idle < 4 && !(await gone()); i++) {
      const d = await js(`const l=[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText.replace(/\\n+/g,' | '));return {asks:l,behind:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.slice(0,120)),activeFile:g().activeFileId?.slice(-80)}`).catch(() => null); if (!d) break; if (!d.asks.length) { idle++; await q.sleep(3000); continue }
      const again = JSON.stringify([d.asks, d.behind, d.activeFile]) === last; last = JSON.stringify([d.asks, d.behind, d.activeFile]); const press = again && then.length ? then.shift() : 'Save'
      idle = 0; log(`QUIT PROMPT ${i} ` + JSON.stringify(d)); await q.shot(`quit-${i}`).catch(() => {}); log(`${press}: ` + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>b.innerText.trim().replace('’',"'")===${JSON.stringify(press)})`)).catch(String)); await q.sleep(5000); files(N); if (press === 'Cancel') { log('after Cancel: app still open ' + !(await gone()) + ', dialogs ' + JSON.stringify(await js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText)`).catch(String))); await texts2(tag); await q.shot('after-cancel'); await q.mainJs("setTimeout(()=>require('electron').app.quit(),200);return 1").catch(() => {}); await q.sleep(5000); last = '' }; log('Windows save dialog calls: ' + JSON.stringify(await Promise.race([q.mainJs('return globalThis.__sv').catch(() => 'app closed'), q.sleep(5000)])))
    }
    log(`app closed by itself: ${await gone()}`); files(N); log(q.ps("Get-ChildItem C:\\trees8\\asked-* | % { $_.Name + ': ' + ((Get-Content $_) -join ' / ') }")); log(await q.killApp().then((r) => r.slice(0, 60)).catch(String)); texts2(tag)
    await step('start after the quit', () => q.startApp(tag)); await q.sleep(12000); await look('AFTER THE QUIT AND A START', N, here); await both(N); files(N); await step('kill', () => q.killApp().then((r) => r.slice(0, 60))); process.exit(0)
  }
  await stop(); log('KEYS\n' + keys(tag)); texts2(tag); await step('start again', () => q.startApp(tag)); await q.sleep(12000); await look('AFTER ANOTHER START', N, move ? (n) => `/mnt/c/trees8/${n}` : here); await both(N); files(N)
  await step('kill', () => q.killApp().then((r) => r.slice(0, 60))); process.exit(0)
}
