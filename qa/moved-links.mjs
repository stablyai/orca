// #79740: a saved chat of a moved project names two files by their full Windows path, one in the project folder and one in a worktree Orca knows. Both must open on Windows. The agent that wrote the links is a stand-in
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 1500) => JSON.stringify(x)?.slice(0, n)
const denied = () => { const o = []; for (const f of readdirSync(q.out).filter((f) => /^app-.*\.log$/.test(f))) for (const l of readFileSync(join(q.out, f), 'utf8').replaceAll('\0', '').split(/\r?\n/)) if (/access denied|EACCES|not authori[sz]ed/i.test(l)) o.push(l.slice(0, 400)); return o }
const shown = () => js(`return {active:g().activeWorktreeId?.replace(/^.*?::/,''),files:(g().openFiles||[]).map(f=>f.filePath),text:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.slice(0,80)),says:[...document.querySelectorAll('[data-sonner-toast],[role=alert]')].map(e=>e.innerText.slice(0,300))}`)
async function one(tag, w) {
  const H = `\\\\wsl.localhost\\qarun\\home\\u\\${w}`, W = [['project', `${H}\\cw\\proj.txt`, 'PROJECT-FILE'], ['worktree', `${H}\\in\\tree.txt`, 'WORKTREE-FILE']]
  q.hold('qarun'); log('stand-in agent ' + q.buildAgent()); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ~/${w}/cw && git worktree add -q -b in ~/${w}/in; echo PROJECT-FILE > proj.txt; echo WORKTREE-FILE > ../in/tree.txt; ls . ../in`))
  await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: H + '\\cw' }))
  await step('open the worktree once', () => openIt(H + '\\in')); const old = await step('open the project', () => openIt(H + '\\cw')); await step('chat there', () => q.newChat('show-paths'), 700)
  const click = async (name, when) => {
    const find = `[...document.querySelectorAll('a')].filter(e=>e.offsetParent&&e.innerText.trim()===${JSON.stringify(name)}).at(-1)`
    log(`${when} ${name}: ${short(await js(`const e=${find};return e&&[e.outerHTML.slice(0,300),e.closest('[data-testid]')?.dataset.testid]`))}`)
    log(`click ${await q.click(q.rect(find))}`); await q.sleep(2500)
    let s = await shown(); const pop = await js(`return [...document.querySelectorAll('[role=dialog],[role=menu],[data-radix-popper-content-wrapper]')].filter(e=>e.offsetParent||e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300))`); log('popup ' + short(pop)); await q.shot(`${tag}-${when}-${name}`.replace(/\W+/g, '-'))
    if (!s.files?.length) { log('Open in the popup: ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=menu] [role=menuitem],[data-radix-popper-content-wrapper] button')].find(e=>/^Open( file| in editor| in Orca)?\\b/i.test(e.innerText.trim())&&!/default|browser|explorer/i.test(e.innerText))`))); await q.sleep(5000); s = await shown() }
    await q.shot(`${tag}-${when}-${name}-end`.replace(/\W+/g, '-')); return s
  }
  const clean = () => js(`for(const f of [...(g().openFiles||[])])g().closeFile(f.id);await zz(1500);return (g().openFiles||[]).length`).catch(String)
  for (const [n, , t] of W) { const s = await click(`link-${n}`, 'before the move'); log(`RESULT before the move, ${n} link: opened ${JSON.stringify(s).includes(t)} ${short(s, 500)}`); await clean(); await openIt(H + '\\cw') }
  await step('add host', () => q.addHost('qarun'), 300); await step('move', () => q.moveAll('qarun'), 900); await q.leaveSettings(); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await step('start after the move', () => q.startApp(tag, OFF)); await q.sleep(12000)
  for (const [n, path, t] of W) {
    await clean(); log('saved chat ' + short(await q.openMoved('cw'), 300)); await q.sleep(2000); const s = await click(`link-${n}`, 'after the move'); log(`RESULT after the move, ${n} link: opened ${JSON.stringify(s).includes(t)} ${short(s, 600)}`); await clean()
    // the same file, read on Windows by the editor in that chat's old project, and by the plain file call
    const e = await js(`const id=await Promise.resolve(g().openFile({filePath:A.path,relativePath:A.path.split('\\\\').pop(),worktreeId:A.wt,language:'plaintext',mode:'edit'})).catch(String);await zz(6000);return id`, { path, wt: old.id }).catch(String), s2 = await shown(); await q.shot(`${tag}-editor-${n}`); log(`RESULT after the move, ${n} file in the editor of the chat's project: opened ${JSON.stringify(s2).includes(t)} ${short([e, s2], 600)}`)
    log(`RESULT after the move, ${n} file by the file call: ${short(await js(`const r=await window.api.fs.readFile({filePath:A.path}).catch(e=>'ERROR '+(e?.message||e));return typeof r==='string'?r:r?.content??r`, { path }).catch(String), 400)}`)
  }
  log('RESULT access denied lines in the main log: ' + short(denied(), 3000)); log('running ' + q.running()); await step('kill', async () => (await q.killApp()).slice(0, 40))
}
export async function run(times = 1) { app(); for (let i = 1; i <= times; i++) { const id = `${i}${Date.now().toString(36).slice(-4)}`; try { await one('ml' + id, 'p' + id) } catch (e) { log('CASE THREW ' + e.stack); try { await q.killApp() } catch {} } } process.exit(0) }
