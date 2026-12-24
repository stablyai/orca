// tabs of workspaces on a Windows drive before and after a move; the same script runs on a build without the fix
import * as q from './lib.mjs'
const { step, log, guest, js, ps } = q
const all = () => js(`const s=g();const T=o=>Object.entries(o||{}).filter(([k,v])=>v?.length);const d=s.editorDrafts||{};return {hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state),workspaces:Object.values(s.worktreesByRepo).flat().map(w=>[w.path,w.displayName]),folders:s.folderWorkspaces.map(f=>[f.name,f.folderPath,f.executionHostId||'local']),tabs:T(s.unifiedTabsByWorktree).map(([k,v])=>[k.replace(/^[^:]{36}/,''),v.map(t=>t.contentType+':'+t.label.slice(0,30))]),drafts:Object.entries(d).map(([k,v])=>[decodeURIComponent(k).slice(-60),String(v).slice(0,40)])}`)
const show = (t) => step(t, async () => { const a = await all(); return typeof a === 'string' ? a : '\n' + Object.entries(a).map(([k, v]) => k + ':\n' + v.map((x) => '   ' + JSON.stringify(x)).join('\n')).join('\n') }, 6000)
const openFile = (wt, path, rel) => js(`const id=await g().openFile({filePath:A.path,relativePath:A.rel,worktreeId:A.wt,language:'plaintext',mode:'edit'});await zz(3000);return id`, { wt, path, rel })
async function edit(text) { const c = await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)); await q.sleep(500); return c + ' ' + await q.type(text) }
const activate = (path) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.path.replace(/\\\\/g,'/').toLowerCase());if(!w)return 'NO WORKSPACE';g().setActiveWorktree(w.id);await zz(6000);return w.id`, { path })
export async function run(tag = 'drive', w = 'w5', T = 'trees', made = false) {
  const at = {}, W = (n) => at[n] ?? `${C}\\${n}`, L = (n) => W(n).replace(/^C:/i, '/mnt/c').replaceAll('\\', '/')
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\`, C = `C:\\${T}`
  log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, T, made ? 'extwt' : 'mntwt extwt gonewt', made ? '' : 'inwt'))
  const folders = () => log(ps(`New-Item -ItemType Directory -Force ${W('mntwt')}\\winp,${C}\\fwc | Out-Null; Set-Content ${W('mntwt')}\\winp\\w.txt 'win base'; Set-Content ${C}\\fwc\\c.txt 'folder on C'; (Get-ChildItem ${C}).Name -join ' '`))
  if (!made) folders()
  const create = async () => {
    for (const [n, repo] of [['mntwt', 'cw'], ['gonewt', 'cw'], ['inwt', 'in']]) {
      const got = await step(`create ${n} in the app`, () => js(`const r=g().repos.find(r=>r.path.endsWith('\\\\'+A.repo));if(!r.worktreeBasePath){await g().updateRepo(r.id,{worktreeBasePath:A.C});await zz(1500)}const x=await g().createWorktree(r.id,A.n).catch(e=>({error:String(e?.message||e)}));await zz(2000);return {path:x.worktree?.path,error:x.error,base:g().repos.find(y=>y.id===r.id).worktreeBasePath}`, { n, repo, C }))
      if (got?.path) at[n] = got.path.replaceAll('/', '\\')
    }
    folders()
  }
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics); await step('show external worktrees', () => js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'}});await zz(1000);return g().settings.worktreeVisibilityDefaults`))
  for (let [n, p, k] of [['cw', U + 'cw', 'git'], ['ok', U + 'ok', 'git'], ['in', U + 'grp\\in', 'git'], ['winp', '', 'folder']]) {
    if (n === 'winp') { if (made) await create(); p = `${W('mntwt')}\\winp` }
    await step('add ' + n, () => js(`const r=await g().addRepoPath(A.p,A.k);await zz(1500);if(A.k==='git')await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(2500);return [r.path,(g().worktreesByRepo[r.id]||[]).map(w=>w.path)]`, { p, k }), 900)
  }
  const fw = await step('folder workspaces', () => js(`const s=g();await s.createProjectGroup('grp','local');await zz(1500);const grp=g().projectGroups.find(x=>x.name==='grp');const repo=g().repos.find(r=>/grp.in$/.test(r.path));const o=[grp?.id,await g().moveProjectToGroup(repo,grp.id)];const mk=async(name,folderPath)=>{const r=await window.api.folderWorkspaces.create({projectGroupId:grp.id,name,folderPath}).catch(e=>String(e.message));return r.folderWorkspace?.id||r};const a=await mk('fwx',A.fx),b=await mk('fwc',A.fc);await zz(2500);return {o,a,b,rows:g().folderWorkspaces.map(f=>[f.id,f.name,f.folderPath])}`, { fx: U + 'grp', fc: C + '\\fwc' }), 900)
  { const id = await step('file tab gonewt, its workspace not opened', () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p.replace(/\\\\/g,'/').toLowerCase());if(!w)return 'NO WORKSPACE';await g().openFile({filePath:A.p+'\\\\a.txt',relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(3000);return w.id`, { p: W('gonewt') })) }
  for (const n of ['mntwt', 'extwt', 'inwt']) {
    const id = await step(`open ${n}`, () => activate(W(n))); if (!/::/.test(id ?? '')) continue
    await step(`file tab ${n}`, () => openFile(id, `${W(n)}\\a.txt`, 'a.txt'))
    if (n === 'mntwt') { await step('type an unsaved edit', () => edit('UNSAVED-811 ')); await step('rename', () => js(`return await g().updateWorktreeMeta(A.id,{displayName:'My drive work',comment:'keep me'})`, { id })); await step('browser tab', () => js(`g().createBrowserTab(A.id,'about:blank');await zz(1500);return 1`, { id })) }
  }
  { const id = await step('open winp', () => activate(`${W('mntwt')}\\winp`)); await step('file tab winp', () => openFile(id, `${W('mntwt')}\\winp\\w.txt`, 'w.txt')); await step('unsaved edit winp', () => edit('UNSAVED-WIN ')) }
  for (const [id, f, rel] of [[fw?.a, U + 'grp\\note.txt', 'note.txt'], [fw?.b, `${C}\\fwc\\c.txt`, 'c.txt']]) { await step('open folder workspace', () => js(`const r=g().setActiveFolderWorkspace(A.id);await zz(6000);return [r,g().activeWorktreeId]`, { id })); await step('file tab folder workspace', () => openFile('folder:' + id, f, rel)) }
  await q.shot('before'); await show('BEFORE'); log(q.cmd(`rmdir /s /q ${W('gonewt')}`))
  await step('add host', () => q.addHost('qarun'), 400); await step('move', () => q.moveAll('qarun'), 3000); await q.leaveSettings(); await q.sleep(6000)
  await show('AFTER'); await step('open the moved drive workspace', async () => { const r = await activate(L('mntwt')); await q.shot('after'); return r })
  await step('shown', () => js(`return document.body.innerText.slice(-700)`), 800)
  await step('kill the app (an unsaved edit makes quitting ask)', async () => { await q.sleep(5000); return q.killApp().then((r) => r.slice(0, 80)) }); await step('start again', () => q.startApp(tag)); await q.sleep(15000); await show('AFTER RESTART')
  const id = await step('open it again', () => activate(L('mntwt')))
  if (!/::/.test(id ?? '')) { log('moved drive workspace not listed'); await step('quit', () => q.killApp()); return }
  await step('show the edited file', () => openFile(id, `${L('mntwt')}/a.txt`, 'a.txt')); await q.shot('after-restart')
  await step('editor text', () => js(`return [...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText)`))
  log('on disk before saving: ' + ps(`Get-Content ${W('mntwt')}\\a.txt`)); await step('Ctrl+S', async () => { await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)); await q.ctrl('s', 83); await q.sleep(4000); return js(`return [...document.querySelectorAll('[role=dialog],[data-sonner-toast]')].map(e=>e.innerText)`) })
  log('on disk after saving: ' + ps(`Get-Content ${W('mntwt')}\\a.txt, ${W('mntwt')}\\winp\\w.txt`))
  await step('terminal there', () => js(`const t=(g().tabsByWorktree[A.id]||[]);return t.map(x=>[x.title,(g().ptyIdsByTabId[x.id]||[]).length])`, { id })); await step('pwd in it', async () => { const c = await q.click(q.rect(`[...document.querySelectorAll('.xterm')].find(e=>e.offsetParent)`)); await q.type('pwd'); await q.sleep(1500); await q.shot('terminal'); return c }); await step('quit', () => q.quitApp())
}
