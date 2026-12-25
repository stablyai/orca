// #79464: one project saved under two spellings of its folder. The older build is main without the fix; chats use a stand-in agent CLI
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { editSession } from './session-edit.mjs'
const { step, log, js, guest } = q, NEW = q.root, OLD = 'D:\\a\\v322', OFF = { ORCA_WSL_MOVE_AUTO: '0' }
const use = (r) => { q.setRoot(r); log(`== build ${r === OLD ? 'WITHOUT the fix' : 'under test'} ${q.sh('git', ['-C', r, 'rev-parse', 'HEAD'])}`) }
const facts = (w) => js(`const s=g(),K=o=>Object.entries(o||{}).filter(([k,v])=>k.includes(A.w)&&(Array.isArray(v)?v.length:v)).map(([k,v])=>[k.replace(/^.*?::/,''),v.map(t=>(t.contentType||'terminal')+':'+String(t.label||t.title||'').slice(0,26))]);return {projects:Object.values(s.worktreesByRepo).flat().filter(x=>x.path.includes(A.w)).map(x=>[x.path,x.displayName,x.parentWorktreeId?'has parent':'']),tabs:K(s.unifiedTabsByWorktree),terminals:K(s.tabsByWorktree),files:(s.openFiles||[]).filter(f=>f.worktreeId.includes(A.w)).map(f=>[f.worktreeId.replace(/^.*?::/,''),f.filePath.split(/[\\\\/]/).pop(),f.isUntitled?'untitled':'named',f.isDirty,(s.editorDrafts||{})[f.id]??null]),waiting:s.strandedEditorDrafts}`, { w })
const show = async (t, w, tag) => { const r = await facts(w); log(`=== ${t}` + (typeof r === 'string' ? ' ' + r : '\n' + Object.entries(r).map(([k, v]) => `  ${k}: ${JSON.stringify(v)}`).join('\n'))); await q.shot(`${tag}-${t.replace(/\W+/g, '-')}`) }
const list = async (t, tag) => { log(`MOVED LIST ${t}: ` + JSON.stringify(await q.moved())); await q.shot(`${tag}-list-${t.replace(/\W+/g, '-')}`) }
const start = (tag, t) => step(t, () => q.startApp(tag, OFF)), end = () => step('end', async () => { await q.sleep(8000); const a = await q.quitApp(); await q.killApp(); return a.slice(0, 60) })
const host = async () => { await step('add host', () => q.addHost('qarun'), 300); await q.sleep(8000) }
const move = async (t) => log(`MOVE ${t}: ` + JSON.stringify(await step('move ' + t, () => q.moveAll('qarun'), 200)).slice(0, 3000))
const map = () => log('Q: ' + q.cmd('net use Q: /delete /y & net use Q: \\\\wsl.localhost\\qarun /persistent:no') + ' ' + q.cmd('dir Q:\\home /b'))
async function begin(tag, w, P1) {
  q.hold('qarun'); log(q.buildAgent()); log(guest('qarun', 'guest-811.sh', w, 't' + w, '', '')); map(); await start(tag, 'start app'); await step('settings', q.basics)
  await q.projects([['cw', P1(w), 'git'], ['ok', `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\ok`, 'git', false]])
  log('repos saved as ' + JSON.stringify(await js(`return g().repos.filter(r=>r.path.includes(A.w)).map(r=>r.path)`, { w })))
}
const cw = (w) => `//wsl.localhost/qarun/home/u/${w}/cw`
const openCw = async (w) => js(`const w=Object.values(g().worktreesByRepo).flat().find(x=>/[\\\\/]cw$/.test(x.path)&&x.path.includes(A.w));if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(6000);return {id:w.id,path:w.path}`, { w })
async function furnish(w, text) { // terminal, file with unsaved text, name
  const x = await step('open cw', () => openCw(w)); await step('terminal, file and name', () => js(`g().createTab(A.id);await zz(5000);const s=A.path.includes('\\\\')?'\\\\':'/';await g().openFile({filePath:A.path+s+'a.txt',relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3500);await g().updateWorktreeMeta(A.id,{displayName:'My first project'});return 1`, x))
  if (text) { log(await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`))); await q.type(text); await q.sleep(5000) } return x
}
async function after(tag, w) {
  await q.leaveSettings(); await q.sleep(8000); await show('after the move', w, tag); await list('after the move', tag); await step('open it on the host', () => openIt(`/home/u/${w}/cw`)); await show('opened on the host', w, tag); await end()
  await start(tag, 'start after the move'); await q.sleep(15000); await step('open it on the host', () => openIt(`/home/u/${w}/cw`)); await show('after a restart', w, tag); await list('after a restart', tag); log('open the chat: ' + JSON.stringify(await q.openMoved('cw'))); await q.sleep(6000); log('CHAT SHOWS ' + JSON.stringify(await js(`return [...document.querySelectorAll('*')].filter(e=>!e.children.length&&e.offsetParent&&/turn-1 edit-|I remember/.test(e.innerText||'')).map(e=>e.innerText.slice(0,80))`))); await q.shot(tag + '-chat')
}
const cases = {
  // steps 1 to 5 and 7: made and restarted on the build without the fix, moved on the build under test
  async old(tag, w, how) {
    const P1 = how === 'dollar' ? (w) => `\\\\wsl$\\qarun\\home\\u\\${w}\\cw` : (w) => `Q:\\home\\u\\${w}\\cw`
    use(OLD); await begin(tag, w, P1); await furnish(w, 'SHOWN '); await show('made', w, tag); await end(); await start(tag, 'start again'); await q.sleep(12000); await step('open cw', () => openCw(w)); await show('restarted without the fix', w, tag); await host(); await move('without the fix'); await q.shot(tag + '-refused'); await q.leaveSettings(); await end()
    if (how !== 'dollar') log('planted: ' + JSON.stringify(editSession(tag, (v) => { const o = []; for (const [k, l] of Object.entries(v.openFilesByWorktree || {})) { if (!k.includes(w) || !/[\\/]cw$/.test(k)) continue; const i = k.indexOf('::') + 2, swap = (s) => s.includes('\\') ? s.replaceAll('\\', '/') : s.replaceAll('/', '\\'), other = k.slice(0, i) + swap(k.slice(i)); const x = l.find((x) => /a\.txt$/.test(x.filePath) && x.dirtyDraftContent); if (!x || o.length) continue; v.openFilesByWorktree[other] = [...(v.openFilesByWorktree[other] || []).filter((y) => !/a\.txt$/.test(y.filePath)), { ...x, filePath: swap(x.filePath), worktreeId: other, dirtyDraftContent: 'OTHER' }]; o.push([k, x.dirtyDraftContent, other]) } return o })))
    use(NEW); await start(tag, 'start, build under test'); await q.sleep(12000); await show('build under test', w, tag); await host(); await move('build under test'); await after(tag, w)
  },
  // step 6: only the build under test
  async fresh(tag, w) { use(NEW); await begin(tag, w, (w) => `Q:\\home\\u\\${w}\\cw`); await furnish(w); await show('made', w, tag); await end(); await start(tag, 'start again'); await q.sleep(12000); await step('open cw', () => openCw(w)); await show('restarted', w, tag); await host(); await move('build under test'); await after(tag, w) },
  // step 5, last part: moved by the build without the fix, which then lists the chat twice
  async listed(tag, w) { use(OLD); await begin(tag, w, (w) => `Q:\\home\\u\\${w}\\cw`); await host(); await move('without the fix'); await q.leaveSettings(); await end(); await start(tag, 'start after the move, without the fix'); await q.sleep(15000); await show('moved without the fix', w, tag); await list('without the fix', tag); await end(); use(NEW); await start(tag, 'start, build under test'); await q.sleep(15000); await list('build under test', tag); log('open the chat: ' + JSON.stringify(await q.openMoved('cw'))); await q.sleep(6000); await q.shot(tag + '-chat') }
}
export async function run(...list) { app(); let i = 0; for (const [n, ...a] of list) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n} ${a}`); try { await cases[n]('sp' + id, 'p' + id, ...a) } catch (e) { log(`CASE ${n} THREW ${e.stack}`) } await step('kill', async () => { try { return (await q.killApp()).slice(0, 40) } catch (e) { return String(e) } }) } log(q.cmd('net use Q: /delete /y')); process.exit(0) }
