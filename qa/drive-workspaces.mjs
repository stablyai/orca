// tabs of workspaces on a Windows drive before and after a move; the same script runs on a build without the fix
import * as q from './lib.mjs'
const { step, log, guest, js, ps } = q
const U = '\\\\wsl.localhost\\qarun\\home\\u\\w5\\'
const all = () => js(`const s=g();const T=o=>Object.entries(o||{}).filter(([k,v])=>v?.length);const d=s.editorDrafts||{};return {hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state),workspaces:Object.values(s.worktreesByRepo).flat().map(w=>[w.path,w.displayName]),folders:s.folderWorkspaces.map(f=>[f.name,f.folderPath,f.executionHostId||'local']),tabs:T(s.unifiedTabsByWorktree).map(([k,v])=>[k.replace(/^[^:]{36}/,''),v.map(t=>t.contentType+':'+t.label.slice(0,30))]),drafts:Object.entries(d).map(([k,v])=>[decodeURIComponent(k).slice(-60),String(v).slice(0,40)])}`)
const show = (t) => step(t, async () => { const a = await all(); return typeof a === 'string' ? a : '\n' + Object.entries(a).map(([k, v]) => k + ':\n' + v.map((x) => '   ' + JSON.stringify(x)).join('\n')).join('\n') }, 6000)
const openFile = (wt, path, rel) => js(`const id=await g().openFile({filePath:A.path,relativePath:A.rel,worktreeId:A.wt,language:'plaintext',mode:'edit'});await zz(3000);return id`, { wt, path, rel })
async function edit(text) { const c = await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)); await q.sleep(500); return c + ' ' + await q.type(text) }
const activate = (path) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.path.replace(/\\\\/g,'/').toLowerCase());if(!w)return 'NO WORKSPACE';g().setActiveWorktree(w.id);await zz(6000);return w.id`, { path })
export async function run(tag = 'drive') {
  log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`); q.hold('qarun'); log(guest('qarun', 'guest-811.sh'))
  log(ps("New-Item -ItemType Directory -Force C:\\trees\\mntwt\\winp,C:\\trees\\fwc | Out-Null; Set-Content C:\\trees\\mntwt\\winp\\w.txt 'win base'; Set-Content C:\\trees\\fwc\\c.txt 'folder on C'; (Get-ChildItem C:\\trees).Name -join ' '"))
  await step('start app', () => q.startApp(tag)); await step('settings', q.basics); await step('show external worktrees', () => js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'}});await zz(1000);return g().settings.worktreeVisibilityDefaults`))
  for (const [n, p, k] of [['cw', U + 'cw', 'git'], ['ok', U + 'ok', 'git'], ['in', U + 'grp\\in', 'git'], ['winp', 'C:\\trees\\mntwt\\winp', 'folder']]) await step('add ' + n, () => js(`const r=await g().addRepoPath(A.p,A.k);await zz(1500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(2500);return [r.path,(g().worktreesByRepo[r.id]||[]).map(w=>w.path)]`, { p, k }), 900)
  const fw = await step('folder workspaces', () => js(`const s=g();await s.createProjectGroup('grp','local');await zz(1500);const grp=g().projectGroups.find(x=>x.name==='grp');const repo=g().repos.find(r=>/grp.in$/.test(r.path));const o=[grp?.id,await g().moveProjectToGroup(repo,grp.id)];const mk=async(name,folderPath)=>{const r=await window.api.folderWorkspaces.create({projectGroupId:grp.id,name,folderPath}).catch(e=>String(e.message));return r.folderWorkspace?.id||r};const a=await mk('fwx',A.fx),b=await mk('fwc','C:\\\\trees\\\\fwc');await zz(2500);return {o,a,b,rows:g().folderWorkspaces.map(f=>[f.id,f.name,f.folderPath])}`, { fx: U + 'grp' }), 900)
  for (const w of ['mntwt', 'extwt', 'gonewt', 'inwt']) {
    const id = await step(`open ${w}`, () => activate('C:\\trees\\' + w)); if (!/::/.test(id ?? '')) continue
    await step(`file tab ${w}`, () => openFile(id, `C:\\trees\\${w}\\a.txt`, 'a.txt'))
    if (w === 'mntwt') { await step('type an unsaved edit', () => edit('UNSAVED-811 ')); await step('rename', () => js(`return await g().updateWorktreeMeta(A.id,{displayName:'My drive work',comment:'keep me'})`, { id })); await step('browser tab', () => js(`g().createBrowserTab(A.id,'about:blank');await zz(1500);return 1`, { id })) }
  }
  { const id = await step('open winp', () => activate('C:\\trees\\mntwt\\winp')); await step('file tab winp', () => openFile(id, 'C:\\trees\\mntwt\\winp\\w.txt', 'w.txt')); await step('unsaved edit winp', () => edit('UNSAVED-WIN ')) }
  for (const [id, f, rel] of [[fw?.a, U + 'grp\\note.txt', 'note.txt'], [fw?.b, 'C:\\trees\\fwc\\c.txt', 'c.txt']]) { await step('open folder workspace', () => js(`const r=g().setActiveFolderWorkspace(A.id);await zz(6000);return [r,g().activeWorktreeId]`, { id })); await step('file tab folder workspace', () => openFile('folder:' + id, f, rel)) }
  await q.shot('before'); await show('BEFORE'); log(q.cmd('rmdir /s /q C:\\trees\\gonewt'))
  await step('add host', () => q.addHost('qarun'), 400); await step('move', () => q.moveAll('qarun'), 3000); await q.leaveSettings(); await q.sleep(6000)
  await show('AFTER'); await step('open the moved drive workspace', async () => { const r = await activate('/mnt/c/trees/mntwt'); await q.shot('after'); return r })
  await step('shown', () => js(`return document.body.innerText.slice(-700)`), 800)
  await step('kill the app (an unsaved edit makes quitting ask)', async () => { await q.sleep(5000); return q.killApp().then((r) => r.slice(0, 80)) }); await step('start again', () => q.startApp(tag)); await q.sleep(15000); await show('AFTER RESTART')
  const id = await step('open it again', () => activate('/mnt/c/trees/mntwt'))
  if (!/::/.test(id ?? '')) { log('moved drive workspace not listed'); await step('quit', () => q.killApp()); return }
  await step('show the edited file', () => openFile(id, '/mnt/c/trees/mntwt/a.txt', 'a.txt')); await q.shot('after-restart')
  await step('editor text', () => js(`return [...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText)`))
  log('on disk before saving: ' + ps('Get-Content C:\\trees\\mntwt\\a.txt')); await step('Ctrl+S', async () => { await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)); await q.ctrl('s', 83); await q.sleep(4000); return js(`return [...document.querySelectorAll('[role=dialog],[data-sonner-toast]')].map(e=>e.innerText)`) })
  log('on disk after saving: ' + ps('Get-Content C:\\trees\\mntwt\\a.txt, C:\\trees\\mntwt\\winp\\w.txt'))
  await step('terminal there', () => js(`const t=(g().tabsByWorktree[A.id]||[]);return t.map(x=>[x.title,(g().ptyIdsByTabId[x.id]||[]).length])`, { id })); await step('quit', () => q.quitApp())
}
