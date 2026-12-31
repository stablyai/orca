// #83364: all worktrees of a C:\ project move out of the distro. No window calls the move yet, so its handler is called in the main process.
// Moved; refused (open chat, busy terminal, changes, late commit, executable file); failed half way; Orca killed at fixed points; put back without losing a file
import { spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { histories, logHistories } from './history.mjs'
import * as q from './lib.mjs'
import { asPrerelease } from './released.mjs'
import { audit, probe, probes, records as processRecords, restart as ownRestart } from './relaunch.mjs'
import { app } from './repoint.mjs'
import { agentSaved, hooksOn } from './agent-record.mjs'
import { drafts, noParent, toSecondWindow, watchRestart } from './restart-watch.mjs'
import { savedTexts } from './saved-paths.mjs'
import { bash, ENDS, git, holdAt, installHook, KEPT, killHeldGit, main, mainFiles, MOVING, newFolder, oldDisk, oldFolder, oldGit, oldLinux, reached, recordOf, records, refs, release, ROOT, same, savedUnder } from './worktree-move-disk.mjs'

const { log, js, sleep, step } = q
let DIRTY = ENDS
let TAG = 'mv', OFF = { ORCA_WSL_MOVE_AUTO: '0' }
// `full`: unsaved edits in both worktrees and a terminal; the rest only have names and notes
let FULL = ['m-go', 'm-twice', 'm-fwd', 'm-back', 'm-own', 'm-fail', 'm-ctl'], NAMES = [...FULL, 'm-cut', 'm-gone', 'm-nogit', 'm-commit', 'm-stop', 'm-chat', 'm-sub']
const J = (value, n = 1500) => JSON.stringify(value)?.slice(0, n)
const setup = (why) => { throw new Error('SETUP: ' + why) }
const verdicts = []
function verdict(name, checks) {
  const failed = Object.entries(checks).filter(([, ok]) => ok !== true).map(([what]) => what)
  const line = `RESULT ${name}: ${failed.length ? 'FAILED ' + failed.join('; ') : 'PASS'} (${Object.keys(checks).length} checks)`
  log(line); verdicts.push(line)
}
const files = () => q.stateFiles(TAG).filter((file) => /\.(json|db|sqlite)$/.test(file))
const both = (read) => Object.fromEntries(ENDS.map((end) => [end, read(end)]))

// ---- Orca
const known = (name) => js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.name));if(!r)return null;await g().fetchWorktrees(r.id).catch(()=>{});await zz(800);
  const p=(g().projects||[]).find(p=>p.sourceRepoIds?.includes(r.id));const rows=g().worktreesByRepo[r.id]||[];const own=new Set(rows.map(w=>w.id));
  return {project:p?.id,path:r.path,runtime:p?.localWindowsRuntimePreference??null,
    worktrees:rows.map(w=>[w.path,w.displayName,w.comment??'']).sort(),
    files:(g().openFiles||[]).filter(f=>own.has(f.worktreeId)).map(f=>[f.filePath,f.isDirty,g().editorDrafts?.[f.id]??null]).sort(),
    terminals:rows.map(w=>[w.path,(g().tabsByWorktree[w.id]||[]).length]).sort()}`, { name })
const open = (path) => js(`const n=p=>p.replace(/\\\\/g,'/').toLowerCase();const w=Object.values(g().worktreesByRepo).flat().find(w=>n(w.path)===n(A.path));if(!w)return null;g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(5000);return w.id`, { path })
const screen = () => js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('\\n')`)
/** every line the terminal on screen holds, also those scrolled out of view, which screen() misses */
const allLines = () => js(`const b=[...(window.__paneManagers?.values()??[])].flatMap(x=>[x.getActivePane?.()??x.getPanes?.()[0]]).find(x=>x?.terminal?.element?.offsetParent)?.terminal.buffer.active;if(!b)return 'NO BUFFER';const o=[];for(let i=0;i<b.length;i++){const l=b.getLine(i);if(l.isWrapped&&o.length)o[o.length-1]+=l.translateToString(true);else o.push(l.translateToString(true))}return o.join('\\n').trim()`)
async function enter(text) {
  await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`)
  const flat = (value) => String(value).replace(/\s+/g, ''), count = async () => flat(await allLines()).split(flat(text)).length, had = await count()
  await q.type(text); const window = await q.win()
  // the terminal sometimes drops a block that is inserted at once
  if (await count() === had) { log('inserted text did not arrive, typed key by key'); for (const key of text) { await window.send('Input.dispatchKeyEvent', { type: 'keyDown', text: key, unmodifiedText: key, key, windowsVirtualKeyCode: /[a-z0-9]/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0 }); await sleep(15) } await sleep(1500); if (await count() === had) log('TYPED TEXT NOT ON SCREEN ' + text) }
  await window.press('Enter', 13); await sleep(500)
  await window.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); window.close(); await sleep(2500)
}
const PROMPT = /u@[^$]*\$/
async function terminal(path) {
  const id = await open(path); if (!id) setup('no workspace ' + path)
  await js(`if(!(g().tabsByWorktree[A.id]||[]).length)g().createTab(A.id);return 1`, { id })
  for (let i = 0; i < 40; i++) {
    if (PROMPT.test(String(await screen()))) return id
    if (i % 5 === 1 && !await screen()) log(`terminal tab in front ${await q.click(q.rect(`[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&!/a\\.txt/.test(e.innerText)&&(/@|Terminal|bash/i.test(e.innerText)||/^m-\\w+-[ab]$/.test(e.innerText.trim())))`))}`)
    await sleep(1000)
  }
  await q.shot('no-prompt-' + basename(path)); setup('no WSL prompt in ' + path)
}
async function use(name) {
  for (const end of ENDS) {
    const id = await open(oldFolder(name, end)); if (!id) setup(`no workspace ${name}-${end}`)
    await js(`await g().updateWorktreeMeta(A.id,{displayName:'Named '+A.key,comment:'Note '+A.key});await zz(500);return 1`, { id, key: `${name}-${end}` })
    if (!FULL.includes(name)) continue
    const left = await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.id===A.id);const p=w.path+(w.path.includes('\\\\')?'\\\\':'/')+'a.txt';
      await g().openFile({filePath:p,relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(2500);
      const f=(g().openFiles||[]).find(f=>f.worktreeId===w.id&&f.filePath===p);if(!f)return 'NO TAB';
      if(A.dirty){g().setEditorDraft(f.id,'DRAFT-'+A.key);g().markFileDirty(f.id,true)}await zz(500);return [f.filePath,g().editorDrafts[f.id]]`, { id, key: `${name}-${end}`, dirty: DIRTY.includes(end) })
    log(`${name}-${end} file ${J(left)}`); if (!Array.isArray(left)) setup(`no file tab in ${name}-${end}`)
  }
  if (FULL.includes(name)) { await terminal(oldFolder(name, 'a')); await enter(`cd sub; echo MARK-${name}`) }
}
async function saved() {
  const all = FULL.flatMap((name) => DIRTY.map((end) => `DRAFT-${name}-${end}`)); let missing = all
  for (let i = 0; i < 60; i++) { const texts = new Set(savedTexts(files(), 'qamove').map(([, text]) => text)); missing = all.filter((draft) => !texts.has(draft)); if (!missing.length) return; await sleep(2000) }
  setup('unsaved edits not on disk: ' + missing)
}

// ---- the move and its journal
const call = async (channel, args) => {
  const answer = await q.mainJs(`const {ipcMain:I,BrowserWindow:B}=require('electron');const f=I._invokeHandlers?.get(${JSON.stringify(channel)});if(!f)return 'NO HANDLER';const w=B.getAllWindows().find(w=>/index\\.html/.test(w.webContents.getURL()));if(!w)return 'NO WINDOW';return JSON.stringify(await f({sender:w.webContents,senderFrame:w.webContents.mainFrame},${JSON.stringify(args)}))`)
  try { return JSON.parse(answer) } catch { return { outcome: 'NOT CALLED ' + answer } }
}
const check = async (name) => { const answer = await call('wslDriveProject:checkWorktreeMoves', { projectId: (await known(name)).project }); log(`${name}: check ${J(answer, 2500)}`); return answer }
const requestOf = (projectId, plan) => ({ projectId, alignLineEndings: false, worktrees: (plan.worktrees ?? []).filter((row) => row.canMove).map(({ path, branch, commit, targetPath }) => ({ path, branch, commit, targetPath })) })
/** the check and what the user would confirm; both worktrees must be able to move */
async function ask(name) {
  const plan = await check(name), request = requestOf((await known(name)).project, plan)
  if (request.worktrees.length !== 2) setup(`${name} can not move: ${J(plan)}`)
  const targets = both((end) => request.worktrees.find(({ path }) => path === oldLinux(name, end))?.targetPath)
  if (!targets.a || !targets.b || ENDS.some((end) => basename(targets[end].replaceAll('\\', '/')) !== `${name}-${end}`)) setup('unexpected folders ' + J(targets))
  return { plan, request, targets }
}
const move = async (name, request) => { const answer = await call('wslDriveProject:moveWorktrees', request); log(`${name}: move answers ${J(answer, 2500)}`); return answer }
const journals = () => files().filter((file) => /distro-worktree-moves$/.test(dirname(file))).flatMap((file) => { try { return [{ file, ...JSON.parse(readFileSync(file, 'utf8')) }] } catch { return [] } })
const journalOf = (name) => journals().find((journal) => journal.worktrees?.some(({ oldPath }) => oldPath === oldLinux(name, 'a')))
async function until(what, test, ms = 120000) { for (const t = Date.now(); Date.now() - t < ms; await sleep(1000)) if (await test()) return true; log(`not within ${ms / 1000} s: ${what}; journals ${J(journals().map(({ phase, rewrittenStores }) => [phase, rewrittenStores]))}`); return false }
const finished = (name) => until(name + ' finished', () => journalOf(name)?.phase === 'finished')
const settledBack = (name) => until(name + ' given back', () => !journalOf(name))
const killAll = () => q.ps(`Get-CimInstance Win32_Process -Filter "Name='electron.exe' OR Name='Orca.exe'" | ? { $_.CommandLine -match 'ud-${TAG}' } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`)
async function kill() { await q.killApp(); log(killAll()); log(killHeldGit()); await sleep(3000); release() }
async function start(title) { q.hold('qarun'); const said = await step(title, () => q.startApp(TAG, OFF)); if (!/page up/.test(String(said))) setup('Orca did not start: ' + title); await sleep(9000) }
/** Orca dies while Git for Windows is between the checkout of `end` and its answer */
async function dieAt(name, end) {
  const { request, targets } = await ask(name)
  holdAt(targets[end], 'sleep'); const answer = move(name, request).catch((error) => 'cut off: ' + error.message)
  const held = await until('checkout of ' + end, () => reached(targets[end]), 90000), phase = journalOf(name)?.phase
  await kill(); log(`${name}: killed after the checkout of ${end}, journal ${phase}; the call ${J(await Promise.race([answer, sleep(5000).then(() => 'did not answer')]))}`)
  if (!held || phase !== 'prepared') setup(`not held at ${end}, journal ${phase}`)
  log(`${name}: dead, records ${J(records(name), 3000)}`)
  return targets
}

// ---- what has to be true afterwards
const look = async (name) => ({ state: await known(name), old: both((end) => oldDisk(name, end)), git: both((end) => oldGit(name, end)), records: records(name), refs: refs(name), main: mainFiles(name) })
/** the terminal of the first worktree still has its text and stands in `sub` */
async function terminalChecks(title, name, path, linux) {
  await terminal(path).catch((error) => log(error.message)); const text = String(await allLines()); await enter('pwd'); const now = String(await screen()); await q.shot(title.replace(/\W+/g, '-')); log(`${title}: terminal ${J(now.slice(-700))}; all lines before ${J(text.slice(-1500), 2000)}`)
  return { 'terminal text kept': text.includes(`MARK-${name}`), 'terminal in its folder': now.replace(/\s+/g, '').includes(`${linux}/sub`) }
}
const named = (state, folders) => J(state?.worktrees.filter(([path]) => folders.some((folder) => same(folder, path))).map(([, label, note]) => [label, note]).sort())
async function moved(title, name, before, targets, stands = targets.a) { // stands: the folder whose `sub` the first terminal was last used in
  const state = await known(name), old = both((end) => savedUnder(files(), oldFolder(name, end))), now = both((end) => newFolder(targets[end])), gitNow = both((end) => oldGit(name, end))
  const kept = both((end) => recordOf(name, oldLinux(name, end))), made = both((end) => recordOf(name, targets[end])), journal = journalOf(name)
  log(`${title}: state ${J(state, 2500)}`); log(`${title}: new folders ${J(now, 2500)}`); log(`${title}: old folders in Git ${J(gitNow)}; records ${J([kept, made], 2500)}`)
  log(`${title}: the profile still names the old folders at ${J(old, 3000)}`)
  const full = FULL.includes(name), wanted = [main(name), targets.a, targets.b], olds = [main(name), oldFolder(name, 'a'), oldFolder(name, 'b')]
  const refOf = (end) => before.git[end][1] === 'detached' ? 'HEAD' : before.git[end][1]
  verdict(title, {
    'journal finished': journal?.phase === 'finished',
    'both worktrees keep their own saved data': !journal?.worktrees?.some(({ keepsSavedState }) => keepsSavedState),
    'project stays at C:\\': same(state?.path, main(name)),
    'Git for Windows, terminals in the distro': state?.runtime?.kind === 'wsl' && state.runtime.git === 'windows-host' && state.runtime.distro === 'qarun',
    'exactly the main checkout and the two new folders': state?.worktrees.length === 3 && wanted.every((folder) => state.worktrees.some(([path]) => same(path, folder))),
    'names and notes kept': named(state, wanted) === named(before.state, olds),
    ...(full ? {
      'open files in the new folders': state?.files.length === 2 && ENDS.every((end) => state.files.some(([path]) => same(path, `${targets[end]}/a.txt`))),
      'unsaved edits kept': ENDS.every((end) => state?.files.some(([path, dirty, text]) => same(path, `${targets[end]}/a.txt`) && dirty && text === `DRAFT-${name}-${end}`)),
      'terminal tabs kept': J(state?.terminals.map(([, count]) => count).sort()) === J(before.state.terminals.map(([, count]) => count).sort()),
      ...(await terminalChecks(title, name, targets.a, q.wp(stands)))
    } : {}),
    'nothing saved under an old folder': ENDS.every((end) => old[end].entries.length === 0),
    'new folders: same commit and branch': ENDS.every((end) => now[end]?.head === before.git[end][0] && now[end].ref === refOf(end)),
    'new folders: exactly the committed files': ENDS.every((end) => now[end]?.status === '' && !now[end].missing.length && !now[end].others.length),
    'new folders not locked': ENDS.every((end) => made[end] && made[end].locked === null),
    'old folders: every file as before': J(both((end) => oldDisk(name, end)), 1e7) === J(before.old, 1e7),
    'old folders: same commit without a branch': ENDS.every((end) => gitNow[end][0] === before.git[end][0] && gitNow[end][1] === 'detached' && J(gitNow[end].slice(2)) === J(before.git[end].slice(2))),
    'old folders locked as kept': ENDS.every((end) => kept[end]?.locked === KEPT),
    'no branch or tag changed': refs(name) === before.refs,
    'main checkout unchanged': J(mainFiles(name), 1e7) === J(before.main, 1e7)
  })
}
/** nothing moved: Orca, both old folders and Git as before. `stays`: new folders that hold somebody's files */
async function returned(title, name, before, targets = null, stays = {}, terminals = FULL.includes(name)) {
  const state = await known(name), now = targets && both((end) => newFolder(targets[end])), olds = [main(name), oldFolder(name, 'a'), oldFolder(name, 'b')]
  const only = (rows) => J(rows?.filter(([path]) => olds.some((folder) => same(path, folder))), 1e5), recordsNow = records(name), were = new Set(before.records.map(({ entry }) => entry)), extra = recordsNow.filter(({ entry }) => !were.has(entry))
  log(`${title}: state ${J(state, 2500)}`); log(`${title}: records ${J(recordsNow, 2500)}; new folders ${J(now, 2000)}`)
  verdict(title, {
    'nothing planned': !journalOf(name),
    'same runtime': J(state?.runtime) === J(before.state.runtime),
    'same workspaces, names and notes': only(state?.worktrees) === only(before.state.worktrees),
    'same open files and unsaved edits': J(state?.files, 1e5) === J(before.state.files, 1e5),
    'same terminal tabs': only(state?.terminals) === only(before.state.terminals),
    ...(terminals ? await terminalChecks(title, name, oldFolder(name, 'a'), oldLinux(name, 'a')) : {}),
    'old folders: every file as before': J(both((end) => oldDisk(name, end)), 1e7) === J(before.old, 1e7),
    'old folders: same branch, commit and status': J(both((end) => oldGit(name, end)), 1e5) === J(before.git, 1e5),
    'old records as before, not locked': J(recordsNow.filter(({ entry }) => were.has(entry)), 1e5) === J(before.records, 1e5),
    'no branch or tag changed': refs(name) === before.refs,
    'main checkout unchanged': J(mainFiles(name), 1e7) === J(before.main, 1e7),
    'no other record left': extra.length === Object.keys(stays).length && extra.every(({ locked }) => locked === null),
    ...(targets ? { 'new folders gone, unless somebody has files there': ENDS.every((end) => !!now[end] === !!stays[end]) } : {})
  })
}

async function prepare() {
  mkdirSync(ROOT, { recursive: true }); release(); q.hold('qarun'); log(q.sh('git', ['--version']))
  log(bash(`G="git -c user.name=qa -c user.email=qa@example.invalid"; mkdir -p /home/u/qamove
for r in ${NAMES.join(' ')}; do d=/mnt/c/qamove/$r; mkdir -p $d/sub && cd $d && git init -q -b main && echo "base $r" > a.txt && echo "$r sub" > sub/s.txt && echo two words > "two words.txt" && echo ignored/ > .gitignore && git add -A && $G commit -qm base
  git worktree add -q -b $r-a /home/u/qamove/$r-a; if [ $r = m-go ]; then git worktree add -q --detach /home/u/qamove/$r-b; else git worktree add -q -b $r-b /home/u/qamove/$r-b; fi
  for w in $r-a $r-b; do cd /home/u/qamove/$w && echo "work $w" > work.txt && git add work.txt && if [ $w != m-go-b ]; then $G commit -qm "work $w"; else git rm -qf --cached work.txt && rm work.txt; fi; mkdir ignored; echo "only here $w" > ignored/keep.txt; git status --porcelain; done
done; cat /mnt/c/qamove/m-go/.git/worktrees/*/gitdir; git -C /mnt/c/qamove/m-go config core.fileMode`))
  for (const name of NAMES) installHook(name)
  // the agent stand-in for the distro (not the real CLI), as in chat-distro.mjs
  const out = join(q.bin, 'claude-linux'); q.buildAgent()
  log('build: ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', '--target=bun-linux-x64', join(import.meta.dirname, 'stand-in-claude.cjs'), '--outfile', out], 240000).slice(-300))
  log('install: ' + q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', '-c', `mkdir -p /opt/qa-agent && cp '${q.wp(out)}' /opt/qa-agent/claude && chmod 755 /opt/qa-agent/claude && chown -R u /opt/qa-agent && ln -sf /opt/qa-agent/claude /usr/local/bin/claude; ls -l /usr/local/bin/claude`))
  await start('start app'); await step('settings', q.basics); await js('await g().updateSettings({experimentalWslHosts:true});await zz(2000);return 1')
  for (const name of NAMES) {
    let rows = await js(`const r=await g().addRepoPath(A.p,'git');await zz(2000);if(!r)return null;await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(1500);return (g().worktreesByRepo[r.id]||[]).map(w=>w.path)`, { p: main(name) })
    for (let i = 0; i < 6 && Array.isArray(rows) && !ENDS.every((end) => rows.some((path) => same(path, oldFolder(name, end)))); i++) { log(`${name}: worktrees not listed yet, try ${i + 1}: ${J(rows)}`); await sleep(5000); rows = await js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.name));if(!r)return null;const own=(g().worktreesByRepo[r.id]||[]).map(w=>w.path);if(own.length)return own;if(A.i)await g().fetchWorktrees(r.id).catch(()=>{});await zz(1500);return (g().worktreesByRepo[r.id]||[]).map(w=>w.path)`, { name, i }) }
    log(`added ${name} ${J(rows)}`); if (!Array.isArray(rows) || !ENDS.every((end) => rows.some((path) => same(path, oldFolder(name, end))))) setup(`${name}: worktrees not listed`)
  }
  for (const name of NAMES) await use(name)
  await saved()
}

async function refusals(before) {
  const name = 'm-stop', { plan, request, targets } = await ask(name)
  const refused = async (title, answer, checks) => verdict(title, { ...checks, 'nothing planned': !journalOf(name), 'no new folder': ENDS.every((end) => !newFolder(targets[end])), 'both branches still in the old folders, not locked': J(records(name).map(({ entry, head, locked }) => [entry, head, locked])) === J(before.records.map(({ entry, head, locked }) => [entry, head, locked])), 'still WSL Git': J((await known(name)).runtime) === J(before.state.runtime) })
  await terminal(oldFolder(name, 'a')); await enter('sleep 54321'); const runs = () => bash("pgrep -c -f '^sleep 54321$'")
  if (runs() !== '1') setup('the program does not run')
  let answer = await move(name, request)
  await refused('refused, a program runs in a terminal', answer, { 'terminals-blocked': answer.outcome === 'terminals-blocked', 'the program still runs': runs() === '1' })
  bash('pkill -f "^sleep 54321$"'); await sleep(3000)
  bash(`echo new > ${oldLinux(name, 'b')}/new.txt`); const dirty = await check(name); answer = await move(name, requestOf(request.projectId, dirty))
  await refused('refused, one of two has a new file', answer, { 'the check says so': dirty.worktrees?.some((row) => row.path === oldLinux(name, 'b') && row.blocker?.kind === 'uncommitted-changes'), changed: answer.outcome === 'changed' })
  bash(`cd ${oldLinux(name, 'b')} && git add new.txt && git -c user.name=qa -c user.email=qa@example.invalid commit -qm late`); answer = await move(name, request)
  await refused('refused, a commit came after the check', answer, { changed: answer.outcome === 'changed', 'the check was before it': plan.worktrees.find((row) => row.path === oldLinux(name, 'b')).commit !== oldGit(name, 'b')[0] })
  bash(`cd ${oldLinux(name, 'b')} && git config core.fileMode true && chmod 755 new.txt && git add new.txt && git -c user.name=qa -c user.email=qa@example.invalid commit -qm exec`); const exec = await check(name); answer = await move(name, requestOf(request.projectId, exec))
  await refused('refused, an executable file with core.fileMode on', answer, { 'the check names the file': exec.worktrees?.some((row) => row.blocker?.kind === 'executable-file' && row.blocker.path === 'new.txt'), changed: answer.outcome === 'changed' })
}

async function chat() {
  const name = 'm-chat', tabs = () => js(`return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).filter(t=>t.contentType==='agent-session').map(t=>[t.id,t.customLabel||t.label])`)
  await open(oldFolder(name, 'a'))
  for (let i = 0; i < 4 && !(await tabs()).length; i++) { log('new chat ' + J(await q.newChat('turn-1 edit-1'), 700)); await sleep(3000); if (!(await tabs()).length) { await q.shot(`no-chat-${i}`); await q.esc() } }
  if (!(await tabs()).length) setup('no chat in the worktree')
  await sleep(8000); log(bash(`cd ${oldLinux(name, 'a')} && git status --porcelain && git add -A && git -c user.name=qa -c user.email=qa@example.invalid commit -qm chat; git log --oneline -3`))
  const { request, plan, targets } = await ask(name), before = await look(name), shown = await tabs(), answer = await move(name, request)
  verdict('refused, a chat is open', { 'the check shows it open': plan.chats?.some(({ path, isOpen }) => path === oldLinux(name, 'a') && isOpen), 'agents-open': answer.outcome === 'agents-open', 'names the chat': J(answer.openChats) === J(shown.map(([, label]) => label)), 'the chat is still there': J(await tabs()) === J(shown) })
  log('after the refusal ' + J(await q.say('turn-1', 6000), 500)); log(bash(`cd ${oldLinux(name, 'a')} && git checkout -q -- . && git clean -fdq && git status --porcelain`))
  await returned('m-chat unchanged', name, before, targets)
  for (const [id] of shown) await js(`g().closeUnifiedTab(A.id,{recordClose:'user'});await zz(1500);return 1`, { id })
  if ((await tabs()).length) setup('the chat tab did not close')
  await sleep(12000); const closed = await ask(name), second = await move(name, closed.request)
  verdict('the chat is closed, then the move goes on', { 'the check still lists the chat, closed': closed.plan.chats?.some(({ path, isOpen }) => path === oldLinux(name, 'a') && !isOpen), restarting: second.outcome === 'restarting' })
  if (second.outcome !== 'restarting') return
  await finished(name); log(killAll()); await sleep(4000); await start('start after the move of m-chat'); await finished(name); await moved('m-chat moved', name, before, closed.targets)
}

/** a folder project in one worktree's `sub` and a folder workspace in the other's: both follow into the new folders */
async function folders(before) {
  const name = 'm-sub', sub = (folder) => folder + (folder.includes('\\') ? '\\' : '/') + 'sub', A = sub(oldFolder(name, 'a')), B = sub(oldFolder(name, 'b'))
  const made = await js(`const r=await g().addRepoPath(A.a,'folder');await zz(2500);if(!r)return 'NO FOLDER PROJECT';await g().fetchWorktrees(r.id).catch(()=>{});await zz(1000);const x=(g().worktreesByRepo[r.id]||[])[0]?.id;await g().createProjectGroup('gsub','local');await zz(1500);const grp=g().projectGroups.find(x=>x.name==='gsub');const f=await window.api.folderWorkspaces.create({projectGroupId:grp.id,name:'wsub',folderPath:A.b});await zz(2500);return {repo:r.id,project:x,workspace:f.folderWorkspace?.id}`, { a: A, b: B }).catch(String)
  log('m-sub: folder project and folder workspace ' + J(made)); if (!made?.project || !made.workspace) setup('no folder project or folder workspace')
  const go = (kind) => js(kind === 'project' ? `g().setActiveView('terminal');g().setActiveWorktree((g().worktreesByRepo[A.r]||[])[0]?.id??A.p);await zz(5000);return g().activeWorktreeId` : `g().setActiveView('terminal');g().setActiveFolderWorkspace(A.w);await zz(5000);return g().activeWorktreeId`, { r: made.repo, p: made.project, w: made.workspace })
  const state = () => js(`const own=[...(g().worktreesByRepo[A.r]||[]).map(w=>w.id),'folder:'+A.w];return {project:g().repos.find(r=>r.id===A.r)?.path??null,workspace:g().folderWorkspaces.find(f=>f.id===A.w)?.folderPath??null,files:(g().openFiles||[]).filter(f=>own.includes(f.worktreeId)).map(f=>[f.filePath,f.isDirty,g().editorDrafts?.[f.id]??null]).sort(),terminals:own.map(id=>(g().tabsByWorktree[id]||[]).length)}`, { r: made.repo, w: made.workspace })
  const shell = async () => { await js(`const id=g().activeWorktreeId;if(!(g().tabsByWorktree[id]||[]).length)g().createTab(id);return 1`); for (let i = 0; i < 40; i++) { const x = String(await screen()); if (PROMPT.test(x) || /PS [^>]*>/.test(x)) break; if (i % 5 === 1 && !x) log('terminal tab in front ' + await q.click(q.rect(`[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&!/s\\.txt/.test(e.innerText)&&/@|Terminal|bash|pwsh|PowerShell/i.test(e.innerText))`))); await sleep(1000) } return String(await allLines()) }
  for (const [kind, path] of [['project', A], ['workspace', B]]) {
    const id = await go(kind); await shell(); await enter('echo MARK-sub-' + kind); const left = await js(`const p=A.p+'\\\\s.txt';await g().openFile({filePath:p,relativePath:'s.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(2500);const f=(g().openFiles||[]).find(f=>f.worktreeId===A.id&&f.filePath===p);if(!f)return 'NO TAB';g().setEditorDraft(f.id,'DRAFT-sub-'+A.k);g().markFileDirty(f.id,true);await zz(800);return [f.filePath,g().editorDrafts[f.id]]`, { p: path, id, k: kind }); log(`m-sub ${kind}: file ${J(left)}`); if (!Array.isArray(left)) setup('no file tab in the folder ' + kind)
  }
  await sleep(12000); const was = await state(); log('m-sub before ' + J(was)); const { request, targets } = await ask(name), answer = await move(name, request); if (answer.outcome !== 'restarting') setup('m-sub not accepted ' + J(answer))
  await finished(name); log(killAll()); await sleep(4000); await start('start after the move of m-sub'); await finished(name); const now = await state(), wanted = { project: sub(targets.a), workspace: sub(targets.b) }; log('m-sub after ' + J(now))
  const checks = { 'folder project in the new folder': same(now.project ?? '', wanted.project), 'folder workspace in the new folder': same(now.workspace ?? '', wanted.workspace), 'terminal tabs kept': J(now.terminals) === J(was.terminals) }
  for (const kind of ['project', 'workspace']) {
    const file = now.files.find(([, , text]) => text === 'DRAFT-sub-' + kind); checks[`${kind}: open file with its unsaved text in the new folder`] = !!file && file[1] === true && same(file[0], wanted[kind] + '/s.txt')
    await go(kind); const lines = await shell(); await q.shot('m-sub-' + kind); log(`m-sub ${kind}: terminal ${J(lines.slice(-900))}`); const last = lines.split('\n').filter(Boolean).at(-1) ?? '', flat = last.replace(/\s+/g, '').replaceAll('\\', '/').toLowerCase(), w = wanted[kind].replaceAll('\\', '/')
    checks[`${kind}: terminal text kept`] = lines.includes('MARK-sub-' + kind); checks[`${kind}: terminal stands in the new folder`] = flat.includes(w.toLowerCase()) || flat.includes(q.wp(wanted[kind].replaceAll('/', '\\')).toLowerCase())
  }
  verdict('m-sub, folder project and folder workspace follow', checks); await moved('m-sub moved', name, before, targets)
}

let wantedParts = null
const part = async (title, work) => { if (wantedParts && !wantedParts.test(title)) return; log(`\n##### ${title}`); try { await work() } catch (error) { const line = `RESULT ${title}: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw-' + title.replace(/\W+/g, '-')).catch(() => '') } }

const orcas = () => q.ps(`Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | ? { $_.CommandLine -notmatch '--type=' } | % { "$($_.ProcessId)@$($_.CreationDate.ToUniversalTime().ToString('HH:mm:ss'))" }`).split(/\s+/).filter(Boolean)
/** after the answer "restarting": does the old Orca end, does a new one come up without help, does its window show */
async function comesBack(name) {
  const born = Date.now()
  const was = String(readFileSync(join(q.tmp, 'app.pid'), 'utf8')).trim(), t = Date.now(), clicked = new Date(t).toISOString().slice(11, 19), seen = []; let fresh = null, looked = false
  while (Date.now() - t < 90000) { const l = orcas(), x = J(l); if (x !== seen.at(-1)?.[1]) seen.push([Date.now() - t, x]); fresh = l.find((row) => !row.startsWith(was + '@') && row.split('@')[1] > clicked) ?? fresh; if (!looked && Date.now() - t > 10000) { looked = true; await q.openAfterQuit(10) } if (fresh && Date.now() - t > 45000) break; await sleep(1500) }
  const stays = fresh ? orcas().includes(fresh) : false; log(`RESULT restart after the move of ${name}: old Orca ${was} ${orcas().some((row) => row.startsWith(was + '@')) ? 'STILL RUNS' : 'ended'}; a new Orca ${fresh ? `came up by itself (${fresh}), still running ${stays}` : 'DID NOT COME UP by itself in 90 s'}; main processes over time [ms, list] ${J(seen)}; page answers ${J(await js('return document.title').catch((e) => String(e).slice(0, 80)))}; journal ${journalOf(name)?.phase}`); if (globalThis.QA_PROBE) { processRecords(born - 5000); probes() }
}
/** a terminal the user opens now, not a restored one */
async function newTerminal(title, folder) {
  await open(folder); const made = await js(`const id=g().activeWorktreeId,t=g().createTab(id);await zz(3000);if(t)g().setActiveTab?.(t.id);await zz(9000);return [id.replace(/^.*?::/,''),t?.id??null,(g().tabsByWorktree[id]||[]).map(x=>[x.id,x.title])]`); for (let i = 0; i < 40 && !PROMPT.test(String(await screen())); i++) await sleep(1000); await enter('pwd'); const now = String(await screen()); await q.shot(title.replace(/\W+/g, '-')); log(`${title}: ${J(made)} ${J(now.slice(-500))}`)
  verdict(title, { 'starts in the new folder': now.replace(/\s+/g, '').includes('$pwd' + q.wp(folder) + 'u@') && !/home\/u\/qamove/.test(now) })
}
const onlyNew = async (title, name, targets) => { const state = await known(name), rows = state?.worktrees.map(([path]) => path), wanted = [main(name), targets.a, targets.b]; await q.shot(title.replace(/\W+/g, '-')); log(`${title}: listed ${J(rows)}`); verdict(title, { 'only the main checkout and the two new folders are listed': rows?.length === 3 && wanted.every((folder) => rows.some((path) => same(path, folder))) }) }
/** the move restarts Orca while an unsaved file is open in the main or in a second window */
export async function restart(where) {
  app(); const name = 'm-go'; FULL = [name]; NAMES = [name]; if (where === 'second') DIRTY = ['a']; if (where === 'no') DIRTY = []; OFF = { ...OFF, ...noParent() }; const title = `restart, unsaved file in the ${where} window`
  try {
    await prepare(); const before = await look(name)
    if (where === 'second') { await open(oldFolder(name, 'a')); await toSecondWindow() } else log('unsaved texts by window ' + J(await drafts()))
    await sleep(5000); const { request, targets } = await ask(name)
    const told = await watchRestart({ title, ask: () => move(name, request), phase: () => journalOf(name)?.phase ?? null, mark: 'checked-out', done: 'finished' })
    if (told.answer.outcome !== 'restarting') setup('not accepted ' + J(told.answer))
    const now = await drafts(); log('unsaved texts by window afterwards ' + J(now)); const list = Array.isArray(now) ? now.flatMap(([, l]) => l ?? []) : []
    verdict(title, { ...told.checks, 'each unsaved text is there once, in the new folder': DIRTY.every((end) => list.filter(([path, text]) => text === `DRAFT-${name}-${end}` && same(path, `${targets[end]}/a.txt`)).length === 1) })
    if (told.fresh && where === 'main') await moved('m-go moved by its own restart', name, before, targets)
  } catch (error) { const line = `RESULT ${title}: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}
/** #83742: the move from the project's settings while Orca no longer opens WSL folders from Windows */
export async function runWindow() {
  app(); const name = 'm-go'; FULL = [name]; NAMES = [name, 'm-ctl']
  const button = (text) => q.click(q.rect(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.disabled&&b.innerText.trim()===${JSON.stringify(text)}).pop()`))
  const said = () => js(`const a=[...document.querySelectorAll('[role=dialog]')].pop();const rows=[...document.querySelectorAll('main,[role=main],[data-settings-section]')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\n+/g,' | '));const page=rows.find(t=>/Project runtime/.test(t))||rows[0]||document.body.innerText.replace(/\\n+/g,' | ');const at=Math.max(0,page.search(/Project runtime/));return {dialog:a?.innerText.replace(/\\n+/g,' | ').slice(0,2500)??null,page:page.slice(at,at+2500),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | '))}`)
  const see = async (title) => { await q.shot(title.replace(/\W+/g, '-')); const now = await said(); log(`SCREEN ${title}: ${J(now, 5500)}`); return now ?? {} }
  async function settings() {
    const id = await js(`return g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.name))?.id`, { name })
    for (const page of [null, 'Hosts & runtime', 'Execution', 'Runtime', 'Hosts', 'General', 'Worktrees & files', 'Repositories & folders']) {
      await js(`g().openSettingsPage();g().openSettingsTarget({pane:'repo',repoId:A.id});await zz(3000);return 1`, { id })
      if (page) { const c = await q.click(q.rect(`[...document.querySelectorAll('button,a,[role=button]')].find(b=>b.offsetParent&&b.innerText.trim().split('\\n')[0]===${JSON.stringify(page)})`)); if (/NOT FOUND/.test(c)) continue; await sleep(2500) }
      if (await js(`return /Project runtime/.test(document.body.innerText)`)) { log(`project settings on ${page ?? 'the first page'}`); await sleep(4000); return }
    }
    await q.shot('no-project-runtime'); setup('no Project runtime in the settings of the project')
  }
  const press = async (text, ms = 6000) => { const c = await button(text); log(`press ${text}: ${c}`); if (/NOT FOUND/.test(c)) { await see('no button ' + text); setup('no button ' + text) } await sleep(ms) }
  try {
    await prepare(); await terminal(oldFolder(name, 'a')); log('TEXT before the quit ' + J(await allLines(), 1500)); const before = { [name]: await look(name), 'm-ctl': await look('m-ctl') }; await saved(); await kill()
    asPrerelease(); OFF = { ...OFF, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }; await start('start with WSL folders offline')
    if (!(await js('return g().wslBridgeOffline===true'))) setup('the app does not report WSL folders as offline')
    await open(oldFolder(name, 'a')); await sleep(4000); log('TEXT offline, before the distro is stopped ' + J(await allLines(), 1500)); await q.shot('offline-workspace'); log('offline workspace says ' + J(await js(`return document.body.innerText.replace(/\\n+/g,' | ').slice(0,3500)`), 3500))
    log('stop ' + await q.stopDistro('qarun')); if (q.running().split(',').includes('qarun')) setup('the distro does not stay stopped')
    await settings(); await press('Use Git for Windows', 20000); const stopped = await see('check with a stopped distro'), woke = q.running().split(',').includes('qarun')
    verdict('check with a stopped distro', { 'the check does not start it': !woke, 'says it is not running': /isn.t running/.test(stopped.page), 'offers Start': /Start qarun/.test(stopped.page) })
    await press('Start qarun', 25000); q.hold('qarun'); const card = await see('check after Start'); verdict('Start', { 'the distro runs': q.running().split(',').includes('qarun'), 'the move is offered': /Move to Windows/.test(card.page) })
    const { targets } = await ask(name); await press('Move to Windows…'); const box = await see('confirmation')
    verdict('confirmation', { 'names both new folders': ENDS.every((end) => String(box.dialog).replaceAll('/', '\\').includes(String(targets[end]).replaceAll('/', '\\'))), 'names the ignored files that stay': /ignored/.test(String(box.dialog)) })
    await press('Move and restart', 2000); await see('right after the click'); await comesBack(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name); await sleep(10000)
    await moved('m-go moved from its settings', name, before[name], targets); await returned('m-ctl untouched', 'm-ctl', before['m-ctl'], null, {}, false)
    await settings(); const notice = await see('notice after the restart'); verdict('notice after the restart', { 'says the workspaces are on the Windows drive': /now on your Windows drive/.test(notice.page), 'names the files only in the old folders': /ignored/.test(notice.page) })
    await press('Dismiss', 3000); await settings(); verdict('notice dismissed', { 'gone when the settings open again': !/now on your Windows drive/.test((await see('after Dismiss')).page) })
  } catch (error) { const line = `RESULT move from the settings: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}
/** what loses the text and folder of the terminal: the offline start, the stopped distro, or the move. No button is used, so main can do it too */
/** the shell history files that hold the command typed in the second worktree */
function shellHistories(name) {
  const list = [], walk = (d) => { let l; try { l = readdirSync(d, { withFileTypes: true }) } catch { return } for (const e of l) { const f = join(d, e.name); if (e.isDirectory()) walk(f); else if (/history/i.test(e.name)) try { const n = readFileSync(f, 'latin1').split(`HIST-${name}-b`).length - 1; if (n) list.push([f.slice(-90), n]) } catch (x) { list.push([f.slice(-90), x.code]) } } }
  for (const d of ['terminal-history', 'terminal-history-wsl']) walk(join(q.dataDir(TAG), 'orca-dev', d)); return list
}
/** in a new terminal of the moved second worktree: arrow-up brings the command typed before the move; asked while the other history file is still held */
async function arrowUp(name, path) {
  const held = !/let go/.test(readFileSync(join(q.out, 'lock.log'), 'utf8'))
  log('SHELL HISTORY in the Orca that came back ' + J(shellHistories(name), 2500))
  const id = await open(path); if (!id) setup('not listed ' + path); const tab = await js('const had=(g().tabsByWorktree[A.id]||[]).map(t=>t.id);g().createTab(A.id);await zz(1500);return (g().tabsByWorktree[A.id]||[]).map(t=>t.id).find(t=>!had.includes(t))', { id }); await sleep(12000)
  await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`)
  const first = String(await allLines()), w = await q.win(), ups = []; for (let i = 0; i < 4; i++) { await w.press('ArrowUp', 38); await sleep(1200); ups.push(String(await allLines()).split('\n').at(-1)) } w.close(); await q.shot('arrow-up'); await js('g().closeTab(A.tab);return 1', { tab }).catch(() => '')
  const line = `RESULT arrow-up in the other moved worktree: ${ups.some((x) => x.includes(`HIST-${name}-b`)) ? 'brings its command' : 'DOES NOT bring its command: FAILED'}, lock held at that start ${held}; lines ${J(ups)}; text before ${J(first.slice(-200))}`; log(line); verdicts.push(line)
}
export async function runText({ offline = true, stop = true, quit = false, lock = false } = {}) {
  app(); const name = 'm-go'; FULL = [name]; NAMES = [name, 'm-ctl']
  try {
    await prepare(); await terminal(oldFolder(name, 'a')); log('TEXT before the quit ' + J(await allLines(), 1500)); if (lock) { await terminal(oldFolder(name, 'b')); await enter('echo HIST-' + name + '-b'); await enter('history -a'); await sleep(1500); log('SHELL HISTORY before the quit ' + J(shellHistories(name), 2500)); await open(oldFolder(name, 'a')); await sleep(2000) } const before = await look(name); await saved(); if (quit) log('quit normally ' + String(await q.quitApp().catch(String)).slice(0, 80)); else await kill(); logHistories('after the end of Orca', TAG, 'MARK-' + name)
    asPrerelease(); if (globalThis.QA_PROBE) audit(); OFF = { ...OFF, ...(globalThis.QA_PROBE ? { ...probe(), ...globalThis.QA_PROBE } : {}), ORCA_QA_WSL_BRIDGE_OFFLINE: offline ? 'on' : 'off' }; await start('start again'); const now = await js('return g().wslBridgeOffline===true'); log('PROOF wslBridgeOffline=' + now); if (now !== offline) setup('the offline switch is not as asked')
    await open(oldFolder(name, 'a')); await sleep(4000); log('TEXT after the start ' + J(await allLines(), 1500)); await q.shot('after-the-start'); logHistories('after it was opened', TAG, 'MARK-' + name)
    if (stop) { log('stop ' + await q.stopDistro('qarun')); await sleep(20000); log('TEXT distro stopped ' + J(await allLines(), 1500)); q.hold('qarun') }
    const { request, targets } = await ask(name), marks = join(q.out, 'marker.log'); if (globalThis.QA_PROBE) { const { spawn } = await import('node:child_process'); const data = join(q.dataDir(TAG), 'orca-dev'), cli = join(q.root, 'out/cli/index.js'), away = { detached: true, stdio: 'ignore', windowsHide: true }; if (!existsSync(cli)) log('build cli: ' + q.sh('cmd.exe', ['/d', '/c', `cd /d ${q.root} && pnpm build:cli`], 600000).slice(-300)); log('CLI there: ' + existsSync(cli)); spawn(process.execPath, [join(import.meta.dirname, 'marker-watch.mjs'), data, 'orca-runtime-restarting.json', marks, cli], away).unref(); if (lock) spawn(process.execPath, [join(import.meta.dirname, 'run-hidden.mjs'), join(q.out, 'lock.log'), 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'history-lock.ps1'), '-Data', data, '-Name', name + '-a', '-Log', join(q.out, 'lock.log'), '-Share', lock === 'none' ? 'None' : 'Read'], away).unref(); await sleep(lock ? 12000 : 2000) }
    if (lock) { const ready = existsSync(join(q.out, 'lock.log')) ? readFileSync(join(q.out, 'lock.log'), 'utf8') : ''; log('LOCK before the move ' + ready); if (!/LOCK ready, files: \S/.test(ready)) setup('the lock helper is not ready') } const answer = await move(name, request); if (answer.outcome !== 'restarting') setup('move not accepted ' + J(answer)); await comesBack(name); if (globalThis.QA_PROBE) try { const seen = readFileSync(marks, 'utf8'); log('MARKER FILE\n' + seen); const markerLine = `RESULT orca-runtime-restarting.json: ${/THERE/.test(seen) ? 'appeared' : 'NEVER SEEN: FAILED'}, ${/ GONE/.test(seen.split('\n').filter((l) => / (GONE|THERE)/.test(l)).at(-1) ?? '') ? 'gone at the end' : 'not gone at the end'}`; log(markerLine); verdicts.push(markerLine); for (const l of [...seen.matchAll(/CLI end: .*/g)].map((m) => 'RESULT ' + m[0])) { log(l); verdicts.push(l) } await q.shot('restarted-by-itself'); await finished(name); logHistories('in the Orca that came back, before it is opened', TAG, 'MARK-' + name); if (!await open(targets.a)) setup('not listed ' + targets.a); await sleep(12000); const back = String(await allLines()); await q.shot('restarted-by-itself-terminal'); log('TEXT in the Orca that came back ' + J(back, 1500)); if (lock) await arrowUp(name, targets.b); if (lock) { await open(targets.a); await sleep(3000) } await enter('pwd'); const at = String(await allLines()).replace(/\s+/g, ''); logHistories('in the Orca that came back, opened', TAG, 'MARK-' + name); if (lock) { const held = readFileSync(join(q.out, 'lock.log'), 'utf8'), l = `RESULT history lock: ${/LOCK holds \(/.test(held) ? 'held' : 'NOT HELD: not tested'}, still held when read ${!/let go/.test(held)}`, seenCopy = readdirSync(q.out).filter((x) => /^probe-/.test(x)).some((x) => readFileSync(join(q.out, x), 'utf8').includes('Copying history that can not be renamed')), folders = histories(TAG, 'MARK-' + name).map((h) => h.id).filter((x) => x.includes(name + '-a')); log('LOCK FILE\n' + held); const all = `${l}, copy line in the log ${seenCopy}, history folders of the pane ${J(folders)}`; log(all); verdicts.push(all) } const line = `RESULT in the Orca that came back: text ${back.includes('MARK-' + name) ? 'kept' : 'LOST: FAILED'}, terminal in sub ${/m-go-a\/subu@|m-go-a\/sub$/.test(at) || at.includes('m-go-a/sub')} (${at.slice(-200)})`; log(line); verdicts.push(line) } catch (e) { const line = 'RESULT in the Orca that came back: THREW ' + e.stack; log(line); verdicts.push(line); await q.shot('restarted-threw').catch(() => '') } log(killAll()); await sleep(4000); logHistories('after the move, before the start', TAG, 'MARK-' + name); await start('start after the move'); await finished(name); await sleep(10000)
    await moved(`m-go moved, offline ${offline}, distro stopped before ${stop}, normal quit ${quit}`, name, before, targets); logHistories('at the end', TAG, 'MARK-' + name)
  } catch (error) { const line = `RESULT terminal text: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}
/** Orca is killed during the start that follows the move, then started again */
export async function runCrash({ offline }) {
  app(); const name = 'm-go'; FULL = [name]; NAMES = [name, 'm-ctl']
  try {
    await prepare(); const before = await look(name); await saved(); await kill(); asPrerelease(); OFF = { ...OFF, ORCA_QA_WSL_BRIDGE_OFFLINE: offline ? 'on' : 'off' }; await start('start again'); const now = await js('return g().wslBridgeOffline===true'); log('PROOF wslBridgeOffline=' + now); if (now !== offline) setup('the offline switch is not as asked')
    const { request, targets } = await ask(name), answer = await move(name, request); await kill(); const file = journalOf(name)?.file; log(`answer ${J(answer)}, journal ${journalOf(name)?.phase}`); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); if (journalOf(name)?.phase !== 'checked-out') log('NOTE not killed before the restart did something')
    q.hold('qarun'); const starting = q.startApp(TAG, OFF).catch(String); let at = 'nothing in 100 s'
    for (const t = Date.now(); Date.now() - t < 100000; await sleep(5)) { let phase; try { phase = JSON.parse(readFileSync(file, 'utf8')).phase } catch { continue } if (phase !== 'checked-out') { at = phase; break } }
    await kill(); await starting; const left = journalOf(name); log(`killed when the journal said ${at}, now ${J([left?.phase, left?.rewrittenStores])}`); const line = `RESULT crash during the converting start: ${left?.phase === 'finished' ? 'the move was over before the kill: NO RESULT' : `killed with the journal at ${left?.phase}, stores done ${J(left?.rewrittenStores)}`}`; log(line); verdicts.push(line); logHistories('dead', TAG, 'MARK-' + name)
    await start('start after the crash'); await finished(name); await sleep(8000); await moved(`crash during the converting start, offline ${offline}`, name, before, targets); logHistories('at the end', TAG, 'MARK-' + name)
  } catch (error) { const line = `RESULT crash: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}
export async function run(only = null) {
  wantedParts = only
  app(); const before = {}
  /** a case that starts with a living Orca, whatever the one before left behind */
  const alive = async () => { if (!Array.isArray(await js('return [1]').catch(() => null))) { await kill(); await start('start again') } }
  try { await prepare(); for (const name of NAMES) before[name] = await look(name); log('before m-go: ' + J(before['m-go'], 4000)) } catch (error) { log('RESULT prepare: ' + (error.stack ?? error)); await q.shot('threw-prepare').catch(() => ''); await q.killApp().catch(() => ''); process.exit(0) }

  await part('refusals', () => refusals(before['m-stop']))
  await part('the second checkout fails, Orca goes on', async () => {
    const name = 'm-fail', { request, targets } = await ask(name), born = await js('return performance.timeOrigin')
    holdAt(targets.b, 'fail'); const answer = await move(name, request), tried = reached(targets.b); release()
    const row = (end) => answer.worktrees?.find(({ path }) => path === oldLinux(name, end))
    verdict('m-fail answer', { 'the second checkout was tried': tried, 'not-moved': answer.outcome === 'not-moved', 'both put back': ENDS.every((end) => row(end)?.outcome === 'put-back'), 'only the second has a reason': !row('a')?.detail && !!row('b')?.detail, 'no restart': await js('return performance.timeOrigin') === born })
    await returned('m-fail put back', name, before[name], targets)
  })
  await part('normal', async () => {
    await alive(); const name = 'm-go', { plan, request, targets } = await ask(name), answer = await move(name, request)
    verdict('m-go accepted', { restarting: answer.outcome === 'restarting', 'names the files that stay behind': plan.worktrees.every((row) => J(row.onlyInOldFolder) === J({ names: ['ignored/'], total: 1 })) })
    if (answer.outcome !== 'restarting') return
    await comesBack(name); await finished(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name)
    await moved('m-go moved', name, before[name], targets)
    const again = await call('wslDriveProject:checkWorktreeMoves', { projectId: (await known(name)).project }); log('checked again ' + J(again)); verdict('m-go has nothing left to move', { 'no worktree offered': !again.worktrees?.length })
    await returned('m-ctl after m-go', 'm-ctl', before['m-ctl'])
    await newTerminal('m-go new terminal in the moved workspace', targets.a)
    for (const k of [1, 2]) { await kill(); await start(`restart ${k} after the move`); await onlyNew(`m-go listed after restart ${k}`, name, targets) }
    await newTerminal('m-go new terminal after two restarts', targets.b)
  })
  await part('folder project and folder workspace inside a worktree', async () => { await alive(); await folders(before['m-sub']) })
  await part('chat', async () => { await alive(); await chat() })
  await part('Orca dies after the last checkout', async () => {
    await alive(); const name = 'm-fwd', targets = await dieAt(name, 'b')
    await start('start after the crash'); await finished(name); await moved('m-fwd finished by the next start', name, before[name], targets)
  })
  await part('Orca dies after the first checkout; the distro is stopped at the next start', async () => {
    await alive(); const name = 'm-back', targets = await dieAt(name, 'a'); if (recordOf(name, targets.a)?.locked?.startsWith(MOVING) !== true) setup('the first new folder has no lock of the move')
    log('stop ' + await q.stopDistro('qarun')); const stopped = !q.running().split(',').includes('qarun'); let woke = null
    const starting = q.startApp(TAG, OFF).catch(String)
    for (const t = Date.now(); Date.now() - t < 120000; await sleep(100)) { const on = q.running().split(',').includes('qarun'); if (!journalOf(name)) break; if (on) { woke = `${Date.now() - t} ms after the start`; break } }
    log(`distro ${woke ? 'RUNNING ' + woke + ', before the move was settled' : 'still stopped when the move was settled'}; ${await starting}`)
    verdict('m-back settled without the distro', { 'distro was stopped': stopped, 'given back before the distro ran': woke === null && !journalOf(name) })
    await kill(); await start('normal start'); await settledBack(name); await returned('m-back given back', name, before[name], targets)
  })
  await part('Orca dies in the middle of the second checkout', async () => {
    await alive(); const name = 'm-cut', targets = await dieAt(name, 'b'), record = recordOf(name, targets.b)
    // Git writes the index last, so this is what a checkout cut off earlier leaves
    rmSync(join(main(name), '.git', 'worktrees', record.entry, 'index')); rmSync(join(targets.b, 'sub', 's.txt'))
    await start('start after the crash'); await settledBack(name); await returned('m-cut given back', name, before[name], targets)
  })
  // a new folder that lost itself or only its .git while the move was prepared: the old folder has to get its branch back
  for (const [name, title, lost] of [['m-gone', 'the second new folder is deleted while Orca is dead', (folder) => folder], ['m-nogit', 'only the .git of the second new folder is deleted while Orca is dead', (folder) => join(folder, '.git')]]) await part(title, async () => {
    await alive(); const targets = await dieAt(name, 'b'); if (!recordOf(name, targets.b)) setup('no record of the second new folder'); if (oldGit(name, 'b')[1] !== 'detached') setup('the old folder still has its branch')
    rmSync(lost(targets.b), { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); log(`${name}: folder there ${existsSync(targets.b)}, .git there ${existsSync(join(targets.b, '.git'))}, journal ${journalOf(name)?.phase}`)
    await start('start after the crash'); await settledBack(name); const record = recordOf(name, targets.b), [, branch] = oldGit(name, 'b')
    verdict(name + ' goes back', { 'the old folder has its branch': branch === before[name].git.b[1], 'the record of the new folder is gone': record === null, 'the new folder is gone': !existsSync(targets.b) })
    await returned(name + ' given back', name, before[name], targets); await kill(); await start('second start'); await returned(name + ', second start', name, before[name], targets)
  })
  await part('somebody has files in the new folders', async () => {
    await alive(); const name = 'm-own', targets = await dieAt(name, 'b'), record = recordOf(name, targets.b)
    mkdirSync(join(targets.a, 'ignored')); writeFileSync(join(targets.a, 'ignored', 'mine.log'), 'mine'); rmSync(join(main(name), '.git', 'worktrees', record.entry, 'index')); truncateSync(join(targets.b, 'work.txt'), 3)
    await start('start after the crash'); await settledBack(name); const text = (...path) => { try { return readFileSync(join(...path), 'utf8') } catch (error) { return error.code } }
    const now = newFolder(targets.a); log(`m-own: ${J([now, text(targets.b, 'work.txt')])}`)
    verdict('m-own keeps the folders', { 'the ignored file is still there': text(targets.a, 'ignored', 'mine.log') === 'mine', 'with every committed file': now?.missing.length === 0 && now.ref === 'HEAD', 'the cut-off file is still there': text(targets.b, 'work.txt') === 'wor' })
    await returned('m-own given back', name, before[name], targets, { a: true, b: true })
  })
  await part('somebody committed in the new folder', async () => {
    await alive(); const name = 'm-commit', targets = await dieAt(name, 'b'), was = before[name]
    appendFileSync(join(targets.a, 'work.txt'), 'more\n'); log(git(targets.a, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qam', 'more')); const made = git(targets.a, 'rev-parse', 'HEAD'); if (made === was.git.a[0]) setup('no new commit')
    await start('start after the crash'); await settledBack(name); const now = both((end) => newFolder(targets[end])), a = oldGit(name, 'a'); log(`m-commit: ${J([now, a, records(name)], 3500)}`)
    verdict('m-commit keeps the commit', { 'nothing planned': !journalOf(name), 'the new folder has the branch with the commit': now.a?.head === made && now.a.ref === `refs/heads/${name}-a` && now.a.others.length === 0 && now.a.missing.length === 0, 'the branch has the commit': refs(name).includes(`refs/heads/${name}-a ${made}`), 'the old folder keeps its files and commit': oldDisk(name, 'a') === was.old.a && a[0] === was.git.a[0], 'the other one is back': now.b === null && J(oldGit(name, 'b')) === J(was.git.b) && oldDisk(name, 'b') === was.old.b, 'no lock left': records(name).every(({ locked }) => locked === null), 'same runtime': J((await known(name)).runtime) === J(was.state.runtime) })
  })
  await part('Orca dies before the restart, and again while it follows', async () => {
    await alive(); const name = 'm-twice', { request, targets } = await ask(name), answer = await move(name, request); await kill(); log(`journal ${journalOf(name)?.phase}`)
    if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); if (journalOf(name)?.phase !== 'checked-out') log('NOTE not killed before the restart did something')
    q.hold('qarun'); const starting = q.startApp(TAG, OFF).catch(String); let at = 'nothing in 100 s'
    const file = journalOf(name).file
    for (const t = Date.now(); Date.now() - t < 100000; await sleep(5)) { let phase; try { phase = JSON.parse(readFileSync(file, 'utf8')).phase } catch { continue } if (phase !== 'checked-out') { at = phase; break } }
    await kill(); await starting; log(`killed when the journal said ${at}, now ${J([journalOf(name)?.phase, journalOf(name)?.rewrittenStores])}`)
    if (journalOf(name)?.phase === 'finished') log('NOTE the move was over before the second kill; this case then only covers the first')
    await start('start after the second crash'); await finished(name); await moved('m-twice moved after two crashes', name, before[name], targets)
  })
  await part('at the end', async () => { await alive(); await returned('m-ctl at the end', 'm-ctl', before['m-ctl']) })
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}

// ---- Git for Windows without `worktree add --lock --reason` (it came with 2.33)
const OLD = { url: 'https://github.com/git-for-windows/git/releases/download/v2.32.0.windows.2/MinGit-2.32.0.2-64-bit.zip', sha: '40e0e8a8a4ccc3399d323b2edfab34fc4ebac7350471525d679d9839b689f4a6' }
/** the official portable build in a folder of its own, first on the PATH of the test app only; the Git of the runner stays */
function oldGitFolder() {
  const folder = join(q.tmp, 'qa-old-git'), zip = join(q.tmp, 'qa-old-git.zip'), exe = join(folder, 'cmd', 'git.exe')
  log('download ' + q.sh('curl.exe', ['-fsSL', '--retry', '3', '-o', zip, OLD.url], 180000))
  const sha = q.ps(`(Get-FileHash '${zip}' -Algorithm SHA256).Hash`).toLowerCase(); if (sha !== OLD.sha) setup('wrong checksum ' + sha)
  log('unpack ' + q.ps(`Expand-Archive -Path '${zip}' -DestinationPath '${folder}' -Force`, 180000)); if (!existsSync(exe)) setup('no git.exe in the archive')
  const version = q.sh(exe, ['--version']); log('old Git ' + version); if (!version.includes('2.32.0')) setup('unexpected version')
  return join(folder, 'cmd')
}
export async function runOldGit() {
  app(); TAG = 'mo'; FULL = NAMES = ['m-old']; const name = 'm-old', normal = OFF; let before
  try {
    OFF = { ...normal, PATH: `${oldGitFolder()};${q.bin};${process.env.PATH}` }
    await prepare(); before = await look(name)
    const used = await q.mainJs(`return require('node:child_process').execFileSync('git',['--version'],{encoding:'utf8'}).trim()`); log('Git the app finds: ' + used); if (!String(used).includes('2.32.0')) setup('the app does not find the old Git')
  } catch (error) { log('RESULT prepare: ' + (error.stack ?? error)); await q.shot('threw-prepare-old').catch(() => ''); await q.killApp().catch(() => ''); process.exit(0) }
  await part('Git for Windows 2.32', async () => {
    const heads = () => J(records(name).map(({ entry }) => readFileSync(join(main(name), '.git', 'worktrees', entry, 'logs', 'HEAD'), 'utf8')), 1e5), was = heads()
    await terminal(oldFolder(name, 'a')); await enter('QAKEEP=yes')
    // a check that already refuses offers nothing to confirm, so the move is then asked with what Git says
    const plan = await check(name), offered = requestOf((await known(name)).project, plan), folder = (end) => `C:\\qamove-new\\${name}-${end}`
    const request = offered.worktrees.length === 2 ? offered : { ...offered, worktrees: ENDS.map((end) => ({ path: oldLinux(name, end), branch: before.git[end][1], commit: before.git[end][0], targetPath: folder(end) })) }
    const targets = both((end) => request.worktrees.find(({ path }) => path === oldLinux(name, end)).targetPath), answer = await move(name, request)
    await terminal(oldFolder(name, 'a')); await enter('echo KEEP-$QAKEEP-'); const shell = String(await screen()), now = heads()
    if (now !== was) log(`the old folders' HEAD logs, before ${was}; now ${now}`)
    verdict('m-old does not move with Git 2.32', { 'does not restart': !/^restarting/.test(answer.outcome), 'says that Git is too old': /too[-_ ]?old/i.test(J([plan, answer], 1e5)) })
    await returned('m-old after the refusal', name, before, targets)
    verdict('m-old refused before anything was touched', { 'no old folder let go of its branch, not even for a moment': now === was, 'the shell in the terminal was not ended': shell.includes('KEEP-yes-') })
  })
  await part('the same project with the Git of the runner', async () => {
    await kill(); OFF = normal; await start('start with the newer Git'); const { request, targets } = await ask(name), answer = await move(name, request)
    if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer))
    await finished(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name); await moved('m-old moved with the newer Git', name, before, targets)
  })
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}

/** opens the project's settings; answers with the notices there */
const settings = async (n) => { const id = await js(`return g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.n))?.id`, { n }); for (const page of [null, 'Hosts & runtime', 'Execution', 'Runtime', 'Hosts', 'General', 'Worktrees & files', 'Repositories & folders']) { await js(`g().openSettingsPage();g().openSettingsTarget({pane:'repo',repoId:A.id});await zz(3000);return 1`, { id }); if (page) { const c = await q.click(q.rect(`[...document.querySelectorAll('button,a,[role=button]')].find(b=>b.offsetParent&&b.innerText.trim().split('\\n')[0]===${JSON.stringify(page)})`)); if (/NOT FOUND/.test(c)) continue; await sleep(2500) } if (await js(`return /Project runtime/.test(document.body.innerText)`)) { await sleep(5000); return js(`return [...document.querySelectorAll('[role=status]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ')).join(' ## ')`) } } await q.shot('no-project-runtime'); setup('no Project runtime in the settings of the project') }
const endRun = async () => { log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0) }
/** #86950: the terminal of worktree a was last used in worktree b's `sub`; both move together */
export async function runOther() {
  app(); OFF = { ...OFF, ...noParent() }; const name = 'm-go'; FULL = [name]; NAMES = [name, 'm-ctl']
  await part('terminal of one worktree, last used in the other', async () => {
    await prepare(); await terminal(oldFolder(name, 'a')); await enter(`cd ${oldLinux(name, 'b')}/sub`); await enter('echo LAST-IN-B'); await enter('pwd'); const text = String(await allLines()); log('before ' + J(text, 1500)); if (!text.replace(/\s+/g, '').includes(`${oldLinux(name, 'b')}/sub`)) setup('the terminal is not in the other worktree'); await saved(); await sleep(8000)
    const before = await look(name), { request, targets } = await ask(name), answer = await move(name, request); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); await comesBack(name); await finished(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name)
    await moved('terminal of one worktree, last used in the other: both moved', name, before, targets, targets.b); const all = String(await allLines()); verdict('its last text is there', { 'LAST-IN-B': all.includes('LAST-IN-B') }) })
  await endRun() }
/** #86941: a sleeping terminal whose project moved out of the distro wakes in the moved folder; with a folder of the distro over it, at home with a line that says so */
export async function runCovered() {
  app(); FULL = ['m-back', 'm-go']; NAMES = [...FULL, 'm-ctl']
  await part('sleeping terminal, its folder covered', async () => {
    await prepare(); await saved(); const name = 'm-back', before = await look(name), { request, targets } = await ask(name); await open(main('m-ctl')); await sleep(3000); const answer = await move(name, request); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); await comesBack(name); await finished(name); log(killAll()); await sleep(4000)
    const at = '/mnt/' + targets.a[0].toLowerCase() + targets.a.slice(2).replaceAll('\\', '/'), root = (s) => q.wsl('-d', 'qarun', '-u', 'root', '--exec', 'sh', '-c', s); q.hold('qarun'); log('cover ' + at + ' ' + root(`mount -t tmpfs none '${at}' && mkdir '${at}/sub' && chmod 777 '${at}' '${at}/sub' && echo unrelated > '${at}/who'; ls -A '${at}'; grep tmpfs /proc/self/mountinfo | tail -1`)); if (!/unrelated/.test(root(`cat '${at}/who'`))) setup('the folder is not covered')
    await start('start with the covered folder'); await finished(name); await terminal(targets.a).catch((e) => log(e.message)); const text = String(await allLines()); await enter('echo "HERE=$PWD"'); const now = String(await allLines()); await q.shot('covered'); log('covered: ' + J(now, 4000)); const flat = now.replace(/\s+/g, ' ')
    verdict('covered folder: the terminal starts at home and says why', { 'at home': /HERE=\/home\/u(?![\w/])/.test(flat), 'not in the unrelated folder': !flat.includes('HERE=/mnt/'), 'names the folder and the drive': flat.replace(/\s/g, '').includes(`Orcadidnotopen${at}`) && flat.includes(`not the folder on your Windows drive ${targets.a[0].toUpperCase()}:`), 'text from before is there': text.includes(`MARK-${name}`) })
    verdict('covered folder: nothing written in it', { same: root(`ls -A '${at}'`).trim().split(/\s+/).sort().join() === 'sub,who' }); log('uncover ' + root(`umount -l '${at}'`)) })
  await part('sleeping terminal, nothing over its folder', async () => {
    const name = 'm-go', before = await look(name), { request, targets } = await ask(name), answer = await move(name, request); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); await comesBack(name); await finished(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name); await moved('nothing over the folder: moved, the terminal wakes in it', name, before, targets) })
  await endRun() }
/** #86998: a tab whose start folder is a Linux path, as resuming a past chat makes it; after the move it is closed and reopened, then once more with a folder of the distro over it */
export async function runStartFolder() {
  app(); const name = 'm-go'; FULL = [name]; NAMES = [name, 'm-ctl']; OFF = { ...OFF, ...noParent() }
  const flat = (x) => String(x).replace(/\s+/g, ''), tabs = () => js(`return (g().tabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.id,t.startupCwd??null,g().activeTabId===t.id])`)
  const show = async (id) => { await js(`g().setActiveTab(A.id);await zz(2500);return 1`, { id }); for (let i = 0; i < 40 && !PROMPT.test(String(await screen())); i++) await sleep(1000) }
  const here = async (t) => { await enter('echo "HERE=$PWD"'); const x = String(await allLines()); await q.shot(t.replace(/\W+/g, '-')); log(`${t}: ${J(x.slice(-900))}`); return flat(x) }
  await part('start folder of a tab, workspace moved', async () => {
    await prepare(); const id = await open(oldFolder(name, 'a')), made = await js(`const t=g().createTab(A.id,undefined,undefined,{startupCwd:A.cwd});await zz(1500);return t?.id??t`, { id, cwd: `${oldLinux(name, 'a')}/sub` }); await show(made); const was = await tabs(); log('tabs ' + J(was)); const row = was.find(([x]) => x === made); if (row?.[1] !== `${oldLinux(name, 'a')}/sub`) setup('the tab has no Linux start folder'); if (!(await here('before the move')).includes(`HERE=${oldLinux(name, 'a')}/sub`)) setup('the tab is not in its start folder'); await saved(); await sleep(6000)
    const before = await look(name), { request, targets } = await ask(name), answer = await move(name, request); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); await comesBack(name); await finished(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name); const at = '/mnt/' + targets.a[0].toLowerCase() + targets.a.slice(2).replaceAll('\\', '/')
    await open(targets.a); await sleep(4000); const now = await tabs(), tab = now.find(([x]) => x === made); log('tabs after the move ' + J(now)); verdict('the saved start folder is the one on the Windows drive', { 'the tab is there': !!tab, 'as C:\\…': tab?.[1] === `${targets.a}\\sub` }); if (!tab) return
    await show(made); verdict('after the move the tab opens in the drive folder', { 'in it': (await here('after the move')).includes(`HERE=${at}/sub`) })
    const again = async () => { const open = (await tabs()).map(([x]) => x), last = open.find((x) => reopened.includes(x)) ?? made; await js(`g().closeTab(A.id,{captureRecentlyClosed:true});await zz(2500);return 1`, { id: last }); const left = (await tabs()).map(([x]) => x), ok = await js(`const r=g().reopenClosedTab(g().activeWorktreeId);await zz(3000);return r`); const fresh = (await tabs()).find(([x]) => !left.includes(x)); log(`closed ${last}, reopened ${J(ok)} ${J(fresh)}`); if (!fresh) setup('the tab did not reopen'); reopened.push(fresh[0]); await show(fresh[0]); return fresh }, reopened = []
    const one = await again(); verdict('closed and reopened: opens in the drive folder', { 'start folder kept': one[1] === `${targets.a}\\sub`, 'in it': (await here('reopened')).includes(`HERE=${at}/sub`) })
    const root = (s) => q.wsl('-d', 'qarun', '-u', 'root', '--exec', 'sh', '-c', s); log('cover ' + root(`mount -t tmpfs none '${at}' && mkdir '${at}/sub' && chmod 777 '${at}' '${at}/sub' && echo unrelated > '${at}/who'; ls -A '${at}'`)); if (!/unrelated/.test(root(`cat '${at}/who'`))) setup('the folder is not covered')
    await again(); const x = await here('reopened with the folder covered'); verdict('covered folder, closed and reopened: at home, with the reason', { 'at home': /HERE=\/home\/u(?![\w/])/.test(x.replace(/u@runner/g, ' u@runner')), 'not in the unrelated folder': !x.includes('HERE=/mnt/'), 'names the folder': x.includes(`Orcadidnotopen${at}`) }); log('uncover ' + root(`umount -l '${at}'`)) })
  await endRun() }
/** a past chat is resumed by click from Agent history: in the distro's folder, and again after the workspace moved to the Windows drive */
export async function runHistory() {
  app(); const name = 'm-go'; FULL = [name]; NAMES = [name, 'm-ctl']; OFF = { ...OFF, ...noParent() }
  const root = (s) => q.wsl('-d', 'qarun', '-u', 'root', '--exec', 'sh', '-c', s), notes = () => root('cat /opt/qa-agent/*.turns.log 2>/dev/null').split('\n').map((x) => x.trim()).filter((x) => /TTY|RESUME|LEFT|ENDED/.test(x)), chats = () => root('ls -la /home/u/.claude/projects/*/*.jsonl')
  const tabs = () => js(`return (g().tabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.id,t.title,t.startupCwd??null,g().activeTabId===t.id])`)
  const ready = async () => { for (let i = 0; i < 40 && !/READY/.test(String(await screen())); i++) await sleep(1000); return /READY/.test(String(await screen())) }
  const panel = async (title) => {
    await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('vault');await zz(8000);return 1`); const rows = () => js(`return [...document.querySelectorAll('.ai-vault-session-row')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\s+/g,' ').slice(0,200))`); let list = await rows(), scope = 'as opened'
    for (const s of ['Project', 'All']) { if (list.some((x) => /terminal turn-1/.test(x))) break; scope = s; log(`${title}: no row, scope ${s} ` + await q.click(q.rect(`[...document.querySelectorAll('button[role=radio]')].find(e=>e.offsetParent&&(e.innerText.trim()===${JSON.stringify(s)}||e.title===${JSON.stringify(s)}))`))); await sleep(6000); list = await rows() }
    await q.shot(`${title}-panel`.replace(/\W+/g, '-')); log(`${title}: scope ${scope}, rows ${J(list)}`); return list }
  const resume = async (title) => {
    const list = await panel(title), was = notes().length, had = (await tabs()).map(([x]) => x); if (!list.some((x) => /terminal turn-1/.test(x))) return { list }
    const row = `[...document.querySelectorAll('.ai-vault-session-row')].find(e=>e.offsetParent&&/terminal turn-1/.test(e.innerText))`; await q.hover(q.rect(row)); await sleep(800); const state = await js(`const b=${row}?.querySelector('[data-testid=ai-vault-session-resume]');return b?[b.getAttribute('aria-label'),b.disabled]:null`); await q.shot(`${title}-row`.replace(/\W+/g, '-')); const said = await q.click(q.rect(`${row}?.querySelector('[data-testid=ai-vault-session-resume]')`)); await sleep(12000); await ready()
    const now = await tabs(), text = String(await allLines()), fresh = notes().slice(was); await q.shot(title.replace(/\W+/g, '-')); const o = { button: state, said, workspace: await js(`return g().activeWorktreeId?.replace(/^.*?::/,'')`), tab: now.filter(([x]) => !had.includes(x)), tabs: now, fresh, toasts: await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=dialog]')].map(e=>e.innerText.slice(0,300))`), screen: text.slice(-1500) }; log(`${title}: ${J(o, 5000)}\n${chats()}`); return o }
  const judge = (title, o, folder, tabFolder) => { const tty = (o.fresh ?? []).find((x) => /TTY/.test(x)) ?? '', back = (o.fresh ?? []).find((x) => /RESUME/.test(x)) ?? ''; verdict(title, { 'the chat is listed': !!o.fresh, 'an agent starts': !!tty, 'in the right folder': tty.includes(` ${folder} TTY `), 'with the old chat': tty.includes(chat) && !!back, 'the chat is saved under that folder': /there true/.test(back), 'the tab starts there': (o.tab ?? []).some(([, , cwd]) => cwd === tabFolder || cwd === null) }) }
  let chat = 'none'
  await part('resume from Agent history after the move', async () => {
    root(`sed -i '1i export QA_TTY_AGENT=1' /home/u/.bashrc /home/u/.profile; chown u: /home/u/.bashrc /home/u/.profile`); await prepare(); await hooksOn()
    await terminal(oldFolder(name, 'a')); await enter(`cd ${oldLinux(name, 'a')}`); await enter('claude'); if (!await ready()) { await q.shot('no-agent'); setup('the stand-in does not run: ' + String(await screen()).slice(-400)) } chat = notes().find((x) => /TTY/.test(x))?.match(/TTY ([0-9a-f-]{36})/)?.[1] ?? 'none'; log(`chat ${chat}\n${notes().join('\n')}\n${chats()}`); await sleep(5000); await enter('leave'); await sleep(4000)
    const one = await resume('history before the move'); judge('control, before the move: Agent history resumes the chat in the distro folder', one, oldLinux(name, 'a'), oldLinux(name, 'a')); if (/READY/.test(String(await screen()))) await enter('leave'); await sleep(4000); await saved(); await sleep(6000); log('agents before the move ' + root('pgrep -af claude || true'))
    const { request, targets } = await ask(name), answer = await move(name, request); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); await comesBack(name); await finished(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name); const at = '/mnt/' + targets.a[0].toLowerCase() + targets.a.slice(2).replaceAll('\\', '/')
    log(`old folder ${root(`ls -A ${oldLinux(name, 'a')} 2>&1 | head -5`)}\nnotes at the start\n${notes().join('\n')}\n${chats()}`); await open(targets.a); await sleep(4000); log('tabs after the move ' + J(await tabs())); const two = await resume('history after the move'); judge('after the move: Agent history resumes the chat in the folder on the Windows drive', two, at, targets.a)
    verdict('after the move: nothing starts in the old folder', { none: !(two.fresh ?? []).some((x) => x.includes(` ${oldLinux(name, 'a')} `)), 'the moved workspace is in front': two.workspace === targets.a })
    if (/READY/.test(String(await screen()))) await enter('leave'); await enter('echo "HERE=$PWD"'); log('the terminal after the agent ' + J(String(await allLines()).slice(-600))) })
  await endRun() }
/** #98447: a past chat of a moved workspace starts in the new folder, or Orca asks. The chats are written by the script, the agents are stand-ins that note the folder they really start in */
export async function runMovedChats(want, { fixed = true, search = true } = {}) {
  app(); const name = 'm-go', ctl = 'm-ctl'; FULL = [name]; NAMES = [name, ctl]; OFF = { ...OFF, ...noParent(), ...(want === 'more' || want === 'win' ? { QA_TTY_AGENT: '1' } : {}), ...(want === 'win' ? { CODEX_HOME: 'C:\\qa own codex' } : {}) }
  const OLD = oldLinux(name, 'a'), ASK = 'Resume in the original folder', root = (s) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'root', '--cd', '/', '--exec', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 90000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
  const up = () => q.running().split(',').includes('qarun'), onWindows = () => { try { return want === 'win' ? q.agentLogAll() : [] } catch { return [] } }, notes = () => [...(up() ? root('cat /opt/qa-agent/*.turns.log 2>/dev/null').split('\n') : []), ...onWindows()].map((x) => x.trim()).filter((x) => / TTY /.test(x)).sort(), where = (l) => l?.match(/pid=\d+ (.+?) TTY /)?.[1] ?? null
  const id = (n) => `${String(n).padStart(8, '0')}-1111-4222-8333-444444444444`, T = (min) => new Date(Date.now() - min * 60000).toISOString(), lines = (l) => l.map((x) => JSON.stringify(x)).join('\n') + '\n'
  const files = {}, put = (path, text) => { files[path] = 1; root(`mkdir -p "$(dirname '${path}')" && base64 -d > '${path}' <<'EOF'\n${Buffer.from(text).toString('base64')}\nEOF\nchown -R u: /home/u/.claude /home/u/.gemini /home/u/.codex /home/u/.omp 2>/dev/null; true`) }
  const claudeRow = (n, cwd, word, at) => ({ parentUuid: null, isSidechain: false, userType: 'external', cwd, sessionId: id(n), version: '2.1.280', type: 'user', message: { role: 'user', content: word }, uuid: id(n + 500), timestamp: at }), claudeFile = (n, cwd) => `/home/u/.claude/projects/${cwd.replace(/[^a-zA-Z0-9]/g, '-')}/${id(n)}.jsonl`
  const claude = (n, cwd, word, min = 30) => put(claudeFile(n, cwd), lines([claudeRow(n, cwd, `${word} chat`, T(min)), { ...claudeRow(n, cwd, '', T(min - 1)), type: 'assistant', uuid: id(n + 600), message: { role: 'assistant', id: 'msg_qa', type: 'message', model: 'fake', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' } }]))
  const gemini = (n, cwd, word, min = 30) => put(`/home/u/.gemini/tmp/p${n}/chats/session-2026-12-31T00-00-${id(n).slice(0, 8)}.json`, JSON.stringify({ sessionId: id(n), projectHash: `p${n}`, startTime: T(min), lastUpdated: T(min - 1), messages: [{ id: '0', type: 'user', timestamp: T(min), content: [{ text: `<session_context>\n- **Workspace Directories:**\n  - ${cwd}\n</session_context>` }] }, { id: '1', type: 'user', timestamp: T(min), content: [{ text: `${word} chat` }] }, { id: '2', type: 'gemini', timestamp: T(min - 1), content: 'Done.', model: 'fake' }] }))
  const codex = (n, cwd, word, min = 30) => { const at = T(min), d = at.slice(0, 10).split('-').join('/'); put(`/home/u/.codex/sessions/${d}/rollout-${at.slice(0, 19).replaceAll(':', '-')}-${id(n)}.jsonl`, lines([{ timestamp: at, type: 'session_meta', payload: { id: id(n), timestamp: at, cwd, originator: 'codex_cli_rs', cli_version: '0.150.0' } }, { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${word} chat` }] } }, { timestamp: T(min - 1), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } }])) }
  const omp = (n, cwd, word, min = 30) => { const at = T(min), stem = `${at.replace(/[:.]/g, '-')}_${id(n)}`, dir = `/home/u/.omp/agent/sessions/--p${n}--`, one = (m, w) => lines([{ type: 'session', version: 3, id: id(m), cwd, timestamp: at }, { type: 'message', message: { role: 'user', content: [{ type: 'text', text: `${w} chat` }] }, timestamp: at }, { type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, timestamp: T(min - 1) }]); put(`${dir}/${stem}.jsonl`, one(n, word)); put(`${dir}/${stem}/${word}-task.jsonl`, one(n + 1, `${word} task`)) }

  const tabs = () => js(`return Object.entries(g().tabsByWorktree).flatMap(([w,l])=>(l||[]).map(t=>[t.id,w.replace(/^.*?::/,''),t.startupCwd??null]))`)
  const DLG = `[...document.querySelectorAll('[role=alertdialog],[role=dialog]')].filter(e=>e.getClientRects().length).find(e=>/original folder/i.test(e.innerText))`
  const dialog = () => js(`const d=${DLG};return d?{text:d.innerText.replace(/\\n+/g,' | ').slice(0,900),buttons:[...d.querySelectorAll('button')].map(b=>b.innerText.trim()).filter(Boolean),focus:document.activeElement?.innerText?.trim()??null}:null`)
  const press = async (label) => { const c = await q.click(q.rect(`[...((${DLG})?.querySelectorAll('button')??[])].find(b=>b.innerText.trim()===${JSON.stringify(label)})`)); await sleep(2500); return c }
  const ROW = (w) => `[...document.querySelectorAll('.ai-vault-session-row')].find(e=>e.offsetParent&&e.innerText.includes(${JSON.stringify(w + ' chat')}))`
  const scope = async (s = 'All') => { const c = await q.click(q.rect(`[...document.querySelectorAll('button[role=radio]')].find(e=>e.offsetParent&&(e.innerText.trim()===${JSON.stringify(s)}||e.title===${JSON.stringify(s)}))`)); await sleep(3500); return c }
  const history = async (fresh = false) => { await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('vault');await zz(3000);return 1`); await scope(); if (fresh) { log('refresh ' + await q.click(q.rect(`[...document.querySelectorAll('button')].find(e=>e.offsetParent&&/refresh/i.test(e.getAttribute('aria-label')??'')&&e.closest('.\\\\@container\\\\/ai-vault,[class*=ai-vault]'))||[...document.querySelectorAll('button')].filter(e=>e.offsetParent&&/^refresh/i.test(e.getAttribute('aria-label')??'')).pop()`))); await sleep(12000) } }
  /** scrolls the list until the row is drawn */
  const find = async (w) => { for (let i = 0; i < 3; i++) { const r = await js(`const row=()=>${ROW(w)};let r=row();if(!r){let c=document.querySelector('.ai-vault-session-row')?.parentElement;while(c&&!(c.scrollHeight>c.clientHeight+10&&/auto|scroll/.test(getComputedStyle(c).overflowY)))c=c.parentElement;if(c)for(let y=0;y<=c.scrollHeight&&!r;y+=150){c.scrollTop=y;await zz(200);r=row()}}if(!r)return null;r.scrollIntoView({block:'center'});await zz(600);return row()?.innerText.replace(/\\s+/g,' ').slice(0,160)??null`); if (r) return r; await sleep(5000) } return null }
  const settle = async (was, ms = 25000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(700)) { const d = await dialog().catch(() => null); if (d) return { dialog: d, fresh: [] }; const n = notes(); if (n.length > was) { await sleep(2500); return { dialog: await dialog(), fresh: notes().slice(was) } } } return { dialog: null, fresh: [] } }
  const toasts = () => js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,300))`)
  const file = (t) => t.replace(/\W+/g, '-').slice(0, 80)
  /** ends the agent that just started, in the tab in front, and closes the tab */
  const end = async (had) => { if (/READY/.test(String(await screen()))) await enter('leave'); await sleep(1500); const now = (await tabs()).filter(([x]) => !had.includes(x)); for (const [x] of now) await js(`g().closeTab(A.id);await zz(800);return 1`, { id: x }); root('pkill -f "[q]a-agent/(claude|others)"; true'); await sleep(1500) }
  /** one start: `go` presses something; then the question or the folder where the agent really runs */
  const act = async (title, w, go) => { const row = w ? await find(w) : 'no row needed'; if (!row) { await q.shot(file(title)); log(`${title}: NO ROW; rows ${J(await js(`return [...document.querySelectorAll('.ai-vault-session-row')].map(e=>e.innerText.replace(/\\s+/g,' ').slice(0,80))`))}`); return null } const had = (await tabs()).map(([x]) => x), was = notes().length; await js(`for(const e of document.querySelectorAll('[data-sonner-toast] [data-close-button]'))e.click();for(const e of [...document.querySelectorAll('button')].filter(e=>e.offsetParent&&/^(Got it|Later)$/.test(e.innerText.trim())))e.click();await zz(1500);return 1`); const said = await go(), o = await settle(was); await q.shot(file(title)); const o2 = { row, said, ...o, tab: (await tabs()).filter(([x]) => !had.includes(x)), toasts: await toasts(), had, was }; log(`${title}: ${J({ ...o2, had: undefined }, 4000)}`); return o2 }
  const play = (w) => async () => { await q.hover(q.rect(ROW(w))); await sleep(500); return q.click(q.rect(`${ROW(w)}?.querySelector('[data-testid=ai-vault-session-resume]')`)) }
  const startsIn = async (title, o, folder) => { verdict(title, o ? { 'no question': !o.dialog, 'one agent starts': o.fresh.length === 1, [`its own record says ${folder}`]: where(o.fresh[0]) === folder } : { 'the chat is listed': false }); if (o?.dialog) await press('Cancel'); if (o) await end(o.had) }
  const asks = async (title, o, folder, both = true) => {
    if (!o) return verdict(title, { 'the chat is listed': false }); const d = o.dialog
    verdict(`${title}: asks, nothing has started`, { asks: !!d?.text.startsWith('Resume in the original folder?'), 'names the old folder': !!d?.text.replaceAll('\\', '/').includes(folder), 'only two choices': J(d?.buttons?.filter((b) => !/^(close|×)$/i.test(b))) === J(['Cancel', ASK]), 'Cancel has the focus': d?.focus === 'Cancel', 'no agent yet': o.fresh.length === 0 && notes().length === o.was }); if (!d) return end(o.had)
    const c = await press('Cancel'); await sleep(8000); verdict(`${title}: Cancel starts nothing`, { closed: !await dialog(), 'no agent': notes().length === o.was, 'no new tab': (await tabs()).every(([x]) => o.had.includes(x)) }); log('cancel ' + c); return both }
  const confirms = async (title, w, go, folder) => { const o = await act(title, w, go); if (!o?.dialog) { verdict(title, { 'the question came again': false }); if (o) await end(o.had); return } await press(ASK); const r = await settle(o.was); await q.shot(file(title + ' yes')); log(`${title}: after the choice ${J(r, 1500)}`); verdict(title, { 'one agent starts': r.fresh.length === 1, [`its own record says ${folder}`]: where(r.fresh[0]) === folder }); await end(o.had) }
  /** Orca is started and the row pressed as soon as the window draws it, while the saved list is on screen */
  const atOnce = async (title, w) => { await q.killApp().catch(() => ''); log(killAll()); await sleep(3000); const was = notes().length; let had = []
    const arm = () => js(`if(window.__armed)return 0;window.__armed=1;window.__fast=null;let wide=0;const t0=Date.now(),iv=setInterval(()=>{try{const s=g();if(!s.rightSidebarOpen)s.setRightSidebarOpen(true);if(s.rightSidebarTab!=='vault')s.setRightSidebarTab('vault')}catch{}if(!wide&&Date.now()-t0>5000){const a=[...document.querySelectorAll('button[role=radio]')].find(e=>e.offsetParent&&e.innerText.trim()==='All');if(a){wide=1;a.click()}}const r=${ROW(w)},b=r?.querySelector('[data-testid=ai-vault-session-resume]');if(!b||b.disabled)return;clearInterval(iv);let p=r;while(p.parentElement&&p.getBoundingClientRect().height<500)p=p.parentElement;window.__fast={afterMs:Date.now()-t0,wide,panel:p.innerText.replace(/\\s+/g,' ').slice(0,260),workspace:g().activeWorktreeId};b.click()},40);return 1`).catch(String); globalThis.PAGE_UP = arm
    const s = await step(title, () => q.startApp(TAG, OFF)); globalThis.PAGE_UP = undefined; if (!/page up/.test(String(s))) setup('Orca did not start'); let fast; for (let i = 0; i < 30 && !(fast = await js('return window.__fast')); i++) { await arm(); await sleep(1000) }; const o = await settle(was); had = (await tabs()).map(([x]) => x).filter((x) => x !== o.newTab); await q.shot(file(title)); log(`${title}: pressed ${J(fast)}, result ${J(o, 3000)}, toasts ${J(await toasts())}`); return fast ? { ...o, was, had } : null }
  const menu = async (w, item) => { await q.hover(q.rect(ROW(w))); await sleep(400); const a = await q.click(q.rect(`${ROW(w)}?.querySelector('[data-testid=ai-vault-session-more-actions]')`)); await sleep(1200); const items = await js(`return [...document.querySelectorAll('[role=menuitem]')].filter(e=>e.offsetParent).map(e=>[e.innerText.trim(),e.getAttribute('aria-disabled')])`); const b = await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&e.innerText.trim()===${JSON.stringify(item)})`)); return { a, items, b } }
  const clip = () => q.mainJs(`return require('electron').clipboard.readText()`), wipe = () => q.mainJs(`require('electron').clipboard.writeText('EMPTY-QA');return 1`)
  const copied = async () => { for (let i = 0; i < 16; i++) { const c = String(await clip()); if (c !== 'EMPTY-QA') return c; if (await dialog()) return null; await sleep(500) } return null }
  /** the copied text as it is, in a terminal of the distro that stands somewhere else */
  const runCopied = (text) => { const was = notes().length; bash(`cat > /tmp/copied <<'QAEOF'\n${text}\nQAEOF\ncd /tmp; export QA_TTY_AGENT=1; (sleep 5; echo leave; sleep 1) | timeout 40 script -qec "bash /tmp/copied" /dev/null | tail -4`); return notes().slice(was) }
  const drag = (w) => async () => js(`const t=${ROW(w)}?.querySelector('[draggable=true]');if(!t)return 'NOT DRAGGABLE';const b=[...document.querySelectorAll('[data-tab-group-body-id][data-worktree-id]')].find(e=>e.getClientRects().length&&e.dataset.worktreeId===g().activeWorktreeId);if(!b)return 'NO TARGET';const d=new DataTransfer(),r=b.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,ev=(e,n,X,Y)=>e.dispatchEvent(new DragEvent(n,{bubbles:true,cancelable:true,composed:true,dataTransfer:d,clientX:X,clientY:Y})),s=t.getBoundingClientRect();ev(t,'dragstart',s.x+5,s.y+5);await zz(800);for(const n of ['dragenter','dragover','dragover','drop']){ev(document.elementFromPoint(x,y),n,x,y);await zz(200)}ev(t,'dragend',x,y);return [...d.types]`)

  await part(`moved chats, ${want}`, async () => {
    root(`sed -i '1i export QA_TTY_AGENT=1' /home/u/.bashrc /home/u/.profile; chown u: /home/u/.bashrc /home/u/.profile; mkdir -p /opt/qa-agent; cat > /opt/qa-agent/others <<'EOF'
#!/bin/bash
case " $* " in *" --version "*|*" -v "*) echo 0.150.0; exit 0;; esac
[ -t 0 ] && [ -t 1 ] || exit 0
echo "$(date -u +%FT%T.%3NZ) pid=$$ $PWD TTY $(basename "$0") args=$*" >> /opt/qa-agent/others.turns.log
echo "Stand-in for $(basename "$0"), not the real one"; echo "READY for the next prompt"
while read -r l; do [ "$l" = leave ] && exit 0; done
EOF
chmod 755 /opt/qa-agent/others; for a in gemini codex omp; do ln -sf /opt/qa-agent/others /usr/local/bin/$a; done; touch /opt/qa-agent/others.turns.log; chown -R u: /opt/qa-agent`)
    await prepare(); root('chown -R u: /opt/qa-agent'); const chatsMade = { claude: [[1, OLD, 'alpha'], [2, OLD, 'bravo'], [3, OLD, 'foxtrot'], [4, OLD, 'sierra'], [5, OLD, 'charlie'], [6, oldLinux(name, 'b'), 'kilo'], [7, oldLinux(ctl, 'a'), 'uniform']], gemini: [[11, OLD, 'golf']], codex: [[21, OLD, 'xray']], omp: [[31, OLD, 'oscar']] }
    for (const [k, l] of Object.entries(chatsMade)) for (const a of l) ({ claude, gemini, codex, omp })[k](...a); log('chats\n' + root(`find /home/u/.claude/projects /home/u/.gemini /home/u/.codex/sessions /home/u/.omp -type f`))
    await open(oldFolder(name, 'a')); await history(true); const seen = {}; for (const w of ['alpha', 'golf', 'xray', 'oscar', 'uniform']) seen[w] = await find(w); log('history before the move ' + J(seen)); await q.shot('history-before-the-move'); if (!seen.alpha || !seen.golf) setup('the written chats are not listed')
    const pre = await act('control before the move, Claude', 'alpha', play('alpha')); await startsIn('control, before the move: Resume starts in the distro folder', pre, OLD); await saved(); await sleep(6000)
    const { request, targets } = await ask(name), answer = await move(name, request); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); await comesBack(name); await finished(name); log(killAll()); await sleep(4000); const mnt = (p) => '/mnt/' + p[0].toLowerCase() + p.slice(2).replaceAll('\\', '/'), NEW = mnt(targets.a); log(`old ${OLD}, new ${NEW}, move at ${journalOf(name)?.createdAt}`)
    if (want === 'main' || want === 'resume') {
      const one = await atOnce('first start after the move, Resume pressed at once, Claude', 'foxtrot'); await (fixed ? startsIn('saved list, Claude: starts in the new folder', one, NEW) : startsIn('main: saved list, Claude, starts in the new folder', one, NEW))
      if (fixed) { const g1 = await atOnce('second start after the move, Resume pressed at once, Gemini', 'golf'); await asks('saved list, Gemini', g1, OLD) }
      await sleep(5000); await open(targets.a); await history(true)
      await startsIn('1 Claude: Resume starts in the new folder', await act('1 Claude resume', 'alpha', play('alpha')), NEW); await history(true); await startsIn('1 Claude: Resume again, starts in the new folder', await act('1 Claude resume again', 'alpha', play('alpha')), NEW)
      if (!fixed) { await startsIn('main: Gemini starts in the new folder', await act('main Gemini', 'golf', play('golf')), NEW); return }
      await asks('2 Gemini', await act('2 Gemini resume', 'golf', play('golf')), OLD); await confirms('2 Gemini: the other button starts it in the old folder', 'golf', play('golf'), OLD)
      root(`cat >> '${claudeFile(2, OLD)}' <<'EOF'\n${JSON.stringify(claudeRow(2, OLD, 'went on there', T(0)))}\nEOF`); await sleep(2000); await history(true); await asks('3 Claude chat that went on in the old folder', await act('3 went on in the old folder', 'bravo', play('bravo')), OLD); await confirms('3 went on in the old folder: the other button starts it there', 'bravo', play('bravo'), OLD)
      await startsIn('5 a worktree that never moved: as before', await act('5 not moved', 'uniform', play('uniform')), oldLinux(ctl, 'a')); await open(targets.a); await history()
      const x = await act('Codex resume', 'xray', play('xray')); log('codex arguments ' + J(x?.fresh)); await startsIn('Codex: Resume starts in the new folder', x, NEW)
      if (await find('oscar')) { await q.click(q.rect(`${ROW('oscar')}?.querySelector('[data-testid=ai-vault-session-toggle-details]')`)); await sleep(6000); const SUB = `[...(${ROW('oscar')}?.querySelectorAll('span[title]')??[])].find(e=>/oscar-task/.test(e.title))?.parentElement?.querySelector('button[aria-label*=esume]')`; const go = async () => q.click(q.rect(SUB)); log('subagent line ' + J(await js(`const b=${SUB};return b?[b.getAttribute('aria-label'),b.disabled]:${ROW('oscar')}?.innerText`))); const o = await act('OMP subagent line', null, go); await asks('OMP subagent line', o, OLD) } else verdict('OMP subagent line', { 'the chat is listed': false })
    }
    if (want === 'win') {
      const H = join(q.tmp, `home-${TAG}`), UNC = (p) => '\\\\wsl.localhost\\qarun' + p.replaceAll('/', '\\'), slug = (c) => c.replace(/[^a-zA-Z0-9]/g, '-'), save = (f, t) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t) }, winFile = (n, cwd) => join(H, '.claude', 'projects', slug(cwd), `${id(n)}.jsonl`)
      const said = (n, cwd, word) => lines([claudeRow(n, cwd, `${word} chat`, T(30)), { ...claudeRow(n, cwd, '', T(29)), type: 'assistant', uuid: id(n + 600), message: { role: 'assistant', id: 'msg_qa', type: 'message', model: 'fake', content: [{ type: 'text', text: 'Done.' }], stop_reason: 'end_turn' } }]), later = (n, cwd) => lines([{ ...claudeRow(n, cwd, 'went on', T(0)), uuid: id(n + 700) }])
      const codexWin = (n, cwd, word) => { const at = T(30); save(join('C:\\qa own codex', 'sessions', ...at.slice(0, 10).split('-'), `rollout-${at.slice(0, 19).replaceAll(':', '-')}-${id(n)}.jsonl`), lines([{ timestamp: at, type: 'session_meta', payload: { id: id(n), timestamp: at, cwd, originator: 'codex_cli_rs', cli_version: '0.150.0' } }, { timestamp: at, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${word} chat` }] } }, { timestamp: T(29), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } }])) }
      const UOLD = UNC(OLD), FOLDERS = [['plain', ''], ['space', 'sp ace'], ['amp', 'R&D']]; for (const f of ['sp ace', 'R&D', 'a^b', 'ab', 'pct%x']) mkdirSync(join(targets.a, f), { recursive: true })
      save(winFile(41, UOLD), said(41, UOLD, 'whiskey')); save(winFile(42, UOLD), said(42, UOLD, 'papa') + later(42, targets.a)); save(winFile(43, UOLD), said(43, UOLD, 'tango') + later(43, targets.a + '2'))
      claude(44, OLD, 'victor'); root(`cat >> '${claudeFile(44, OLD)}' <<'EOF'\n${later(44, NEW)}EOF`)
      FOLDERS.forEach(([w, f], i) => { const c = f ? `${UOLD}\\${f}` : UOLD; save(winFile(50 + i, c), said(50 + i, c, `wincla${w}`)); codexWin(60 + i, c, `wincod${w}`); if (f) { claude(70 + i, `${OLD}/${f}`, `lincla${w}`); codex(80 + i, `${OLD}/${f}`, `lincod${w}`) } })
      await start('start after the move'); await finished(name); await open(targets.a); await history(true)
      const starts = async (title, o, quiet = 'no question') => { const at = where(o?.fresh[0]); verdict(title, o ? { [quiet]: !o.dialog, 'one agent starts': o.fresh.length === 1, 'its own record names the new folder': [NEW, targets.a].includes(at) } : { 'the chat is listed': false }); log(`${title}: ran in ${at}`); if (o?.dialog) await press('Cancel'); if (o) await end(o.had) }
      await starts('saved in the distro, last line in the new folder: starts there', await act('distro last line new folder', 'victor', play('victor')))
      await open(targets.a); await history(); const offer = async (w) => [await find(w), await js(`const b=${ROW(w)}?.querySelector('[data-testid=ai-vault-session-resume]');return b?[b.getAttribute('aria-label'),b.disabled]:null`)], runs = () => js(`return g().projects.filter(p=>JSON.stringify(p.localWindowsRuntimePreference??null)!=='null').map(p=>[p.displayName??p.name??p.id,p.localWindowsRuntimePreference])`)
      log('agents in the distro, Windows chat ' + J(await offer('whiskey')) + ' runs ' + J(await runs()))
      log('Run on Windows ' + await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&b.innerText.trim()==='Run on Windows')`))); await sleep(6000); await js(`[...document.querySelectorAll('button')].find(b=>/^(Dismiss|Close)/.test(b.getAttribute('aria-label')??'')&&/Add a setup script/.test(b.parentElement?.parentElement?.innerText??''))?.click();await zz(800);return 1`); await q.shot('run-on-windows'); log('confirm ' + await js(`const b=[...document.querySelectorAll('button')].find(b=>b.offsetParent&&!b.disabled&&/^(Run on Windows|Apply runtime change)$/.test(b.innerText.trim()));if(!b)return 'NO BUTTON';b.scrollIntoView({block:'center'});b.click();return b.innerText`)); await sleep(10000); await q.shot('run-on-windows-done'); log('then ' + J(await js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.slice(0,600))`)) + ' runs ' + J(await runs()) + ' toasts ' + J(await toasts()))
      await open(targets.a); await history(true); if ((await runs()).find(([n]) => n === 'm-go')?.[1].kind !== 'windows-host') { log('set by the store ' + J(await js(`const p=g().projects.find(p=>(p.displayName??p.name)==='m-go');await g().updateProject(p.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await zz(3000);return p.id`))); await history(true) } log('runs ' + J(await runs())); log('agents on Windows, Windows chat ' + J(await offer('whiskey')) + ' distro chat ' + J(await offer('alpha')))
      await starts('saved on Windows, Claude: first Resume starts in the new folder', await act('Windows Claude resume', 'whiskey', play('whiskey')))
      const own = () => readFileSync(winFile(41, UOLD), 'utf8').trim().split('\n').map((l) => JSON.parse(l).cwd), before = own(); log('its file names ' + J(before)); if (!before.includes(targets.a)) { appendFileSync(winFile(41, UOLD), later(41, targets.a)); log('the stand-in writes its own file, so the line of the new folder is added here') }
      log('files of this chat ' + J(readdirSync(join(H, '.claude', 'projects')).filter((d) => existsSync(join(H, '.claude', 'projects', d, `${id(41)}.jsonl`))))); await sleep(2000); await history(true)
      await starts('saved on Windows, Claude: second Resume starts in the new folder', await act('Windows Claude resume again', 'whiskey', play('whiskey'))); await history(true)
      await starts('saved on Windows, last line in the new folder: starts there', await act('last line new folder', 'papa', play('papa')))
      await asks('saved on Windows, last line in a folder named like the new one plus 2', await act('last line folder 2', 'tango', play('tango')), OLD)
      if (!search) return
      const rec = 'C:\\qa-rec', recLog = join(rec, 'starts.jsonl'); save(join(rec, 'rec.cjs'), `require('fs').appendFileSync(${J(recLog)},JSON.stringify({agent:process.argv[2],cwd:process.cwd(),args:process.argv.slice(3),codexHome:process.env.CODEX_HOME??null})+'\\n')\n`); for (const a of ['claude', 'codex']) save(join(rec, a + '.cmd'), `@node "%~dp0rec.cjs" ${a} %*\r\n`)
      const envOf = { CODEX_HOME: 'C:\\outer-codex-home' }; for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'ProgramFiles', 'ProgramData', 'PSModulePath']) if (process.env[k]) envOf[k] = process.env[k]; envOf.PATH = `${rec};${process.env.PATH}`
      const SHELLS = { 'Windows PowerShell': ['powershell.exe', ['-NoProfile', '-Command', '-']], 'PowerShell 7': ['pwsh.exe', ['-NoProfile', '-Command', '-']], 'typed into cmd': ['cmd.exe', ['/d', '/q', '/k']] }
      const typed = (sh, line) => { rmSync(recLog, { force: true }); const [exe, args] = SHELLS[sh], x = spawnSync(exe, args, { input: `${line}\r\nexit\r\n`, cwd: 'C:\\', env: envOf, encoding: 'utf8', timeout: 60000, windowsHide: true }); let l = []; try { l = readFileSync(recLog, 'utf8').trim().split('\n').map((y) => JSON.parse(y)) } catch {} return { l, said: `${x.error?.code ?? ''} ${x.stdout ?? ''}${x.stderr ?? ''}`.trim().slice(-300) } }
      log('build the command: ' + q.sh('cmd', ['/c', `cd /d ${q.root} && pnpm run build:cli`], 900000).slice(-200)); log('search on ' + J(await js(`await g().updateSettings({aiVaultSearch:{enabled:true,historyDays:null}});await zz(20000);return g().settings.aiVaultSearch`))); process.env.ORCA_USER_DATA_PATH = await q.mainJs(`return require('electron').app.getPath('userData')`)
      const hit = async (w) => { let t; for (let i = 0; i < 12; i++) { t = q.sh('node', [join(q.root, 'out', 'cli', 'index.js'), 'search', w, '--json'], 90000); try { const h = JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)).result.hits.find((x) => x.title?.includes(`${w} chat`)); if (h) return h } catch {} await sleep(5000) } log(`search ${w}: NOT FOUND ${t.slice(0, 600)}`); return null }
      for (const [w, f] of FOLDERS) for (const [k, agent] of [['wincla', 'claude'], ['wincod', 'codex']]) {
        const title = `search, saved on Windows, ${agent}, folder ${f || 'plain'}`, h = await hit(k + w); if (!h) { verdict(title, { 'the chat is found': false }); continue }
        log(`${title}: movedTo ${J(h.movedTo)} codexHome ${J(h.source?.codexHome)}\nLINE ${h.resumeCommand ?? 'none'}`); if (/amp|caret|percent/.test(w)) { verdict(`${title}: no command`, { 'known as moved': h.movedTo !== undefined, 'no command': h.resumeCommand === undefined }); continue }
        if (!h.resumeCommand) { verdict(title, { 'a command': false }); continue } const to = f ? join(targets.a, f) : targets.a
        for (const sh of Object.keys(SHELLS)) { const o = typed(sh, h.resumeCommand), one = o.l[0], ok = { 'one agent': o.l.length === 1, 'right agent': one?.agent === agent, 'the new folder': one?.cwd === to, ...(agent === 'codex' && h.source?.codexHome ? { 'CODEX_HOME of the chat': one?.codexHome === h.source.codexHome } : {}) }; log(`${sh}, ${title}: ${J(o)}`); if (sh === 'typed into cmd') log(`NOTE ${sh}, ${title}: ${J(ok)}`); else verdict(`${title}, ${sh}`, ok) }
      }
      for (const [w, f] of FOLDERS) if (f) for (const [k, agent] of [['lincla', 'claude'], ['lincod', 'codex']]) { const title = `search, saved in the distro, ${agent}, folder ${f}`, h = await hit(k + w), c = h?.resumeCommand, a = c ? runCopied(c) : []; log(`${title}\nLINE ${c}\nit ran ${J(a)}`); verdict(title, { 'a command': !!c, 'one agent': a.length === 1, 'its own record names the new folder': where(a[0]) === `${NEW}/${f}` }) }
    }
    if (want === 'ways') {
      await start('start after the move'); await finished(name); await open(targets.a); await js(`const id=g().activeWorktreeId;if(!(g().tabsByWorktree[id]||[]).length)g().createTab(id);await zz(6000);return 1`); await history(true)
      { await find('charlie'); await wipe(); const m = await menu('charlie', 'Copy Resume Command'), c = await copied(); log(`copy, Claude: ${J(m)}\nCOPIED ${c}`); await q.shot('copy-claude'); const f = c ? runCopied(c) : []; log('it ran ' + J(f)); verdict('4 copy, Claude: the copied command starts it in the new folder', { 'no question': !!c, 'names the new folder': !!c?.includes(NEW), 'not the old one': !c?.includes(OLD), 'its own record says so': where(f[0]) === NEW }); if (await dialog()) await press('Cancel') }
      { await find('golf'); await wipe(); const m = await menu('golf', 'Copy Resume Command'); let c = await copied(), d = await dialog(); await q.shot('copy-gemini'); log(`copy, Gemini: ${J(m)} question ${J(d)} copied ${c}`); await press('Cancel'); await sleep(2500); const no = String(await clip()); await find('golf'); await menu('golf', 'Copy Resume Command'); await copied(); await press(ASK); c = await copied(); const f = c ? runCopied(c) : []; log(`COPIED ${c}\nit ran ${J(f)}`); verdict('4 copy, Gemini: asks, Cancel copies nothing, the other button copies the old folder', { asks: !!d, 'Cancel copies nothing': no === 'EMPTY-QA', 'then the old folder': where(f[0]) === OLD }) }
      await startsIn('4 drag, Claude: starts in the new folder', await act('4 drag Claude', 'charlie', drag('charlie')), NEW); await open(targets.a); await history()
      await asks('4 drag, Gemini', await act('4 drag Gemini', 'golf', drag('golf')), OLD); await confirms('4 drag, Gemini: the other button starts it in the old folder', 'golf', drag('golf'), OLD)
      { let moved = null; const aside = targets.b + '-x'; try { renameSync(targets.b, aside); moved = true } catch (e) { log('new folder not renamed: ' + e.message) } if (moved) { const shut = () => js(`const l=[...document.querySelectorAll('[data-sonner-toast] button')].filter(b=>!b.innerText.trim());l.forEach(b=>b.click());await zz(1500);return [l.length,document.querySelectorAll('[data-sonner-toast]').length]`); for (let i = 0; i < 40 && !(await toasts()).length; i++) await sleep(1000); log('toasts closed ' + J([await shut(), await shut()])); log('buttons of the row ' + J([await find('kilo'), await js(`return [...(${ROW('kilo')}?.querySelectorAll('button')??[])].map(b=>[b.getAttribute('aria-label'),b.disabled])`)])); const o = await act('new folder renamed away', 'kilo', play('kilo')); await asks('new folder renamed away, Claude', o, oldLinux(name, 'b')); try { renameSync(aside, targets.b) } catch (e) { log('NOT RENAMED BACK ' + e.message) } await sleep(8000); await history(true); await startsIn('renamed back: starts in the new folder', await act('new folder is back', 'kilo', play('kilo')), mnt(targets.b)) } else log('RESULT new folder renamed away: NO RESULT, the folder is held') }
      { await open(targets.a); await history(); const f = journalOf(name).file, text = readFileSync(f, 'utf8'); writeFileSync(f, '{"version":1,"broken'); log('move record unreadable: ' + f.split(/[\\/]/).slice(-2).join('/')); try { await asks('8 move record unreadable, Claude', await act('8 record unreadable Claude', 'alpha', play('alpha')), OLD); await asks('8 move record unreadable, Gemini', await act('8 record unreadable Gemini', 'golf', play('golf')), OLD) } finally { writeFileSync(f, text) } await sleep(2000); await startsIn('8 record readable again: starts in the new folder', await act('8 record is back', 'alpha', play('alpha')), NEW) }
    }
    if (want === 'stopped') {
      await start('start after the move'); await finished(name); await open(targets.a); await history(true); await js(`for(const l of Object.values(g().tabsByWorktree))for(const t of [...(l||[])])g().closeTab(t.id);await zz(3000);return 1`); const listed = () => js(`return [...document.querySelectorAll('.ai-vault-session-row')].map(e=>e.innerText.replace(/\\s+/g,' ').slice(0,60))`); log('listed before the stop ' + J(await listed()))
      const seenUp = async (ms) => { const t = Date.now(), at = []; while (Date.now() - t < ms) { if (up()) at.push(Math.round((Date.now() - t) / 1000)); await sleep(1500) } return at }
      log('stop ' + await q.stopDistro('qarun')); await sleep(12000); const quiet = await seenUp(20000); log('running after the stop, before anything is pressed: ' + J(quiet)); if (quiet.length) setup('the distro does not stay stopped')
      log('listed after the stop, left open ' + J(await listed())); await sleep(500); const opened = await seenUp(45000); await q.shot('stopped-history'); verdict('distro stopped: the open history does not start it', { stopped: !opened.length })
      const g2 = await find('golf'); if (!g2) verdict('7 distro stopped, Gemini', { 'the chat is listed': false }); else { await play('golf')(); const t = Date.now(); let d = null; while (!d && Date.now() - t < 25000) { d = await dialog(); if (!d) await sleep(400) } const on = up(), ms = Date.now() - t; await q.shot('stopped-gemini'); log(`Gemini: question ${J(d)} after ${ms} ms, distro running ${on}, toasts ${J(await toasts())}`); const later = await seenUp(12000); if (d) await press('Cancel'); const after = await seenUp(15000); verdict('7 distro stopped, Gemini: the check itself does not start it, nor does Cancel', { asks: !!d, 'stopped while asking': !on && !later.length, 'stopped after Cancel': !after.length }) }
      if (fixed) { if (up()) { log('stop again ' + await q.stopDistro('qarun')); await sleep(15000) } const row = await find('sierra'), was = 0; if (!row) verdict('7 distro stopped, Claude', { 'the chat is listed': false }); else { const before = up(); await play('sierra')(); const t = Date.now(); while (!up() && Date.now() - t < 40000) await sleep(300); const ms = Date.now() - t; let f = []; for (let i = 0; i < 40 && !(f = notes().filter((l) => l.includes(id(4)))).length; i++) await sleep(1000); await q.shot('stopped-claude'); log(`Claude: running before ${before}, up after ${ms} ms, started ${J(f)}, toasts ${J(await toasts())}, question ${J(await dialog())}, ${was}`); verdict('7 distro stopped, Claude: Resume starts it in the new folder', { 'it was stopped': !before, 'no question': !await dialog(), 'one agent': f.length === 1, 'its own record says so': where(f[0]) === NEW }) } }
      await js(`for(const l of Object.values(g().tabsByWorktree))for(const t of [...(l||[])])g().closeTab(t.id);await zz(3000);return 1`)
      if (up()) { log('stop for reopening ' + await q.stopDistro('qarun')); await sleep(30000) } await js(`g().setRightSidebarTab('explorer');await zz(2500);g().setRightSidebarTab('vault');await zz(2000);return 1`); await scope(); const again = await seenUp(45000); await q.shot('stopped-reopened'); log('listed after opening it again ' + J(await listed())); verdict('distro stopped: opening the history again does not start it', { stopped: !again.length })
    }
    if (want === 'more') {
      await start('start after the move'); await finished(name); await open(targets.a); await history(true)
      try { await find('golf'); await q.hover(q.rect(ROW('golf'))); await sleep(400); const was = notes().length, had = (await tabs()).map(([x]) => x), c = await q.click(q.rect(`${ROW('golf')}?.querySelector('[data-testid=ai-vault-session-continue-in-new-session]')`)); await sleep(6000); await q.shot('hand-off'); const d = await js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>[e.innerText.replace(/\\n+/g,' | ').slice(0,1500),[...e.querySelectorAll('button')].map(b=>[b.innerText.trim()||b.getAttribute('aria-label'),b.disabled])])`); log(`hand off ${c}: ${J(d, 4000)}`); const b = await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].filter(e=>e.getClientRects().length&&!e.disabled).find(b=>/^(Hand off|Hand Off|Start|Launch|Continue|New session|Create)/.test(b.innerText.trim()))`)); const o = await settle(was, 40000); await q.shot('hand-off-started'); log(`hand off pressed ${b}: ${J(o, 4000)} tabs ${J((await tabs()).filter(([x]) => !had.includes(x)))} toasts ${J(await toasts())}`); if (o.fresh.length) verdict('Hand Off to Agent, Gemini chat: starts in the new folder', { 'no question': !o.dialog, 'its own record says so': where(o.fresh[0]) === NEW, 'never the old folder': !o.fresh.some((l) => where(l) === OLD) }); else log('RESULT Hand Off to Agent: NO RESULT, no agent started'); await q.esc(); await end(had) } catch (e) { log('RESULT Hand Off to Agent: THREW ' + e.stack) }
      try { log('build the command: ' + q.sh('cmd', ['/c', `cd /d ${q.root} && pnpm run build:cli`], 900000).slice(-300)); log('search on ' + J(await js(`await g().updateSettings({aiVaultSearch:{enabled:true,historyDays:null}});await zz(20000);return g().settings.aiVaultSearch`))); process.env.ORCA_USER_DATA_PATH = await q.mainJs(`return require('electron').app.getPath('userData')`); const cli = (...a) => q.sh('node', [join(q.root, 'out', 'cli', 'index.js'), 'search', ...a], 90000), hits = async (w) => { let r; for (let i = 0; i < 12; i++) { r = cli(w, '--json'); if (r.includes(`${w} chat`) || /resumeCommand/.test(r)) break; await sleep(5000) } log(`search ${w}: ${r.slice(0, 2500)}`); return r }
        const a = await hits('charlie'), g3 = await hits('golf'), x = await hits('xray'); await hits('uniform'); log('plain text ' + cli('golf').slice(0, 1200)); const cmd = (r) => r.match(/"resumeCommand":\s*("(?:[^"\\]|\\.)*")/)?.[1] ?? null; if (/charlie/.test(a) && /golf/.test(g3)) verdict('orca search --json', { 'Claude: the new folder': !!cmd(a)?.includes(NEW) && !cmd(a).includes(OLD), 'Gemini: no command': cmd(g3) === null, 'Codex: the new folder, resume_cwd=current': !!cmd(x)?.includes(NEW) && cmd(x).includes('tui.resume_cwd=current') }); else log('RESULT orca search: NO RESULT'); for (const [w, r] of [['Claude', a], ['Codex', x]]) { const c = JSON.parse(cmd(r) ?? 'null'), f = c ? runCopied(c) : []; log(`${w} from search: ${c}\nit ran ${J(f)}`); verdict(`orca search, ${w}: its command, run in the distro, starts in the new folder`, { 'a command': !!c, 'one agent': f.length === 1, 'its own record says so': where(f[0]) === NEW }) } } catch (e) { log('RESULT orca search: THREW ' + e.stack) }
      { const W = 'C:\\qa-dbl'; mkdirSync(W, { recursive: true }); writeFileSync(join(W, 'a.txt'), 'base\n'); for (const a of [['init', '-q', '-b', 'main'], ['add', 'a.txt'], ['commit', '-qm', 'base']]) log(git(W, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', ...a)); const p = await q.addProject(W, 'git'); log('project ' + J(p)); await q.openWorkspace(p.id); await sleep(3000); let r; for (let i = 0; i < 3; i++) { r = await q.newChat('turn-1 delta chat'); if (!/NOCARD|NOCHAT/.test(J(r))) break; await q.esc(); await sleep(4000) } log('native chat ' + J(r)); await sleep(6000); await history(true); const row = await find('delta'); log('row ' + row); const ttys = () => { try { return q.agentLogAll().filter((l) => / TTY /.test(l) && /qa-dbl/i.test(l)) } catch { return [] } }, was = ttys().length, had = (await tabs()).map(([x]) => x)
        await q.hover(q.rect(ROW('delta'))); await sleep(400); log('menu ' + await q.click(q.rect(`${ROW('delta')}?.querySelector('[data-testid=ai-vault-session-more-actions]')`))); await sleep(1500); const at = await js(`const e=[...document.querySelectorAll('[role=menuitem]')].find(e=>e.offsetParent&&/^(Resume in New Terminal|Open a copy in terminal)$/.test(e.innerText.trim()));if(!e)return [...document.querySelectorAll('[role=menuitem]')].map(e=>e.innerText);const b=e.getBoundingClientRect();return [b.x+b.width/2,b.y+b.height/2,e.innerText.trim()]`); await q.shot('double-click-menu'); log('item ' + J(at)); if (typeof at?.[0] !== 'number') log('RESULT double click: NO RESULT, no such item'); else { const s = await q.page(); for (const clickCount of [1, 2]) for (const type of ['mousePressed', 'mouseReleased']) await s.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', clickCount }); s.close(); await sleep(20000); await q.shot('double-click-after'); const now = (await tabs()).filter(([x]) => !had.includes(x)), f = ttys().slice(was); log(`double click: new tabs ${J(now)}, agents ${J(f, 2500)}, toasts ${J(await toasts())}, dialogs ${J(await js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText.slice(0,300))`))}`); verdict(`double click on "${at[2]}": one terminal`, { 'one new terminal tab': now.length === 1, 'one agent': f.length === 1 }) } }
    }
  })
  await endRun() }
/** #86962: the choice to set core.autocrlf. window: taken in the dialog; crash: killed before and during the start that follows; locked, readonly: Git's config can't be written */
export async function runEndings(how) {
  app(); const name = 'm-go'; FULL = [name, ...(how === 'crash' ? ['m-back', 'm-own'] : [])]; NAMES = [...FULL, 'm-ctl']; const value = (n = name) => git(main(n), 'config', '--local', '--get', 'core.autocrlf').replace(/\s*\[exit 1\]\s*$/, '').trim(), config = (n = name) => join(main(n), '.git', 'config')
  const button = (text) => q.click(q.rect(`[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.disabled&&b.innerText.trim()===${JSON.stringify(text)}).pop()`)), press = async (text, ms) => { const c = await button(text); log(`press ${text}: ${c}`); if (!/clicked/.test(c)) { await q.shot('no-button'); setup('no button ' + text) } await sleep(ms) }
  const after = async (title, n, before, targets, works) => { const j = journalOf(n), v = value(n); await moved(`${title}: the move finished`, n, before, targets); const notice = String(await settings(n)); await q.shot(title.replace(/\W+/g, '-') + '-notice'); await q.leaveSettings().catch(() => ''); log(`${title}: core.autocrlf ${J(v)}, journal ${J([j?.phase, j?.lineEndings ?? null])}, notice ${notice}`); const told = /git config core\.autocrlf true/.test(notice); verdict(title, works === null ? { 'set without the notice, or not set with the notice': (v === 'true') !== told, 'a notice about the move': /now on your Windows drive/.test(notice) } : works ? { 'core.autocrlf is true': v === 'true', 'the notice does not complain': /now on your Windows drive/.test(notice) && !told } : { 'core.autocrlf is not set': v === '', 'the notice names the command': told }) }
  const accept = async (n) => { const { request, targets } = await ask(n), before = await look(n), answer = await move(n, { ...request, alignLineEndings: true }); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer)); return { targets, before } }
  await part('line endings, ' + how, async () => {
    log('system value ' + q.sh('git', ['config', '--system', 'core.autocrlf', 'true']) + q.sh('git', ['config', '--system', '--get', 'core.autocrlf'])); await prepare(); await saved(); for (const n of FULL) if (value(n) !== '') setup(`${n} has a value already: ${value(n)}`)
    if (how === 'window') {
      const { targets } = await ask(name), before = await look(name); log('settings ' + await settings(name)); await press('Check if they can move', 20000); await press('Move to Windows…', 6000); const boxes = () => js(`const d=[...document.querySelectorAll('[role=dialog]')].pop();return {text:d?.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,2500),boxes:[...(d?.querySelectorAll('[role=checkbox],[role=switch],input[type=checkbox]')||[])].map(c=>[c.closest('label,div')?.innerText.trim().slice(0,160),c.getAttribute('aria-checked')??String(c.checked)])}`); const b = await boxes(); log('dialog ' + J(b, 4000)); await q.shot('dialog'); if (!b.boxes.length) setup('no checkbox in the dialog')
      if (b.boxes[0][1] !== 'true') { log('checkbox ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog]')].pop()?.querySelector('[role=checkbox],[role=switch],input[type=checkbox]')`))); await sleep(1500); const c = await boxes(); log('now ' + J(c.boxes)); if (c.boxes[0][1] !== 'true') setup('the checkbox is not ticked') }
      await press('Move and restart', 2000); await comesBack(name); await finished(name); log(killAll()); await sleep(4000); await start('start after the move'); await after('ticked in the dialog, normal restart', name, before, targets, true); return }
    if (how === 'crash') {
      { const { targets, before } = await accept(name); await kill(); const j = journalOf(name); log(`killed before the restart: journal ${J([j?.phase, j?.lineEndings])}, value ${J(value())}`); const early = j?.phase === 'checked-out' && value() === ''; if (!early) log('NOTE not killed before the restart did something'); await start('start after the first kill'); await finished(name); await after(`killed before the restart${early ? '' : ' (TOO LATE, this is the normal way)'}`, name, before, targets, true) }
      let hit = false; for (const n of ['m-back', 'm-own']) { if (hit) break; const { targets, before } = await accept(n); await kill(); const f = journalOf(n)?.file; if (!f || journalOf(n).phase !== 'checked-out') { log(`${n}: NOTE killed too late`); await start('start again'); continue }
        q.hold('qarun'); const starting = q.startApp(TAG, OFF).catch(String); let at = null; for (const t = Date.now(); Date.now() - t < 100000; await sleep(2)) { let j; try { j = JSON.parse(readFileSync(f, 'utf8')) } catch { continue } if (j.phase !== 'checked-out' || j.worktreeIds?.length) { at = j; break } } try { process.kill(Number(String(readFileSync(join(q.tmp, 'app.pid'), 'utf8')).trim())) } catch (e) { log('kill ' + e.message) } await kill(); await starting; const left = journalOf(n); log(`${n}: killed when the journal said ${J([at?.phase, at?.worktreeIds?.length, at?.lineEndings])}, now ${J([left?.phase, left?.lineEndings])}, value ${J(value(n))}`); hit = left?.phase === 'checked-out' && left.lineEndings === 'asked'
        await start('start after the kill'); await finished(n); await after(`killed during the start that follows${hit ? '' : ' (AFTER the write, so the choice was not open any more)'}`, n, before, targets, true) }
      if (!hit) { const line = 'RESULT killed between the rewrite and the setting: NO RESULT, always too late'; log(line); verdicts.push(line) } return }
    const { targets, before } = await accept(name); await kill(); log(`dead: journal ${J([journalOf(name)?.phase, journalOf(name)?.lineEndings])}, value ${J(value())}`); if (journalOf(name)?.phase !== 'checked-out') setup('killed too late')
    if (how === 'locked') writeFileSync(config() + '.lock', ''); else log('read-only ' + q.cmd(`attrib +R ${config()} & attrib ${config()}`)); await start('start with a config that cannot be written'); await finished(name); await after(how === 'locked' ? 'config locked' : 'config read-only', name, before, targets, how === 'locked' ? false : null)
    if (how === 'locked') rmSync(config() + '.lock', { force: true }); else log(q.cmd(`attrib -R ${config()}`)) })
  await endRun() }
/** a git.exe that waits before it runs the command named in C:\qamove-ctl\wait, then is the Git of the runner */
function waitingGit() {
  const folder = join(q.tmp, 'qa-waiting-git'), src = join(folder, 'git.cjs'), real = q.sh('where.exe', ['git']).split(/\r?\n/)[0].trim(); mkdirSync(folder, { recursive: true })
  writeFileSync(src, `const fs=require('node:fs'),{spawnSync}=require('node:child_process');const a=process.argv.slice(2),w='C:/qamove-ctl/wait';let t='';try{t=fs.readFileSync(w,'utf8').trim()}catch{}const [cmd,dir='qamove']=t.split('|');if(t&&a.includes(cmd)&&(process.cwd()+' '+a.join(' ')).toLowerCase().includes(dir)){fs.writeFileSync('C:/qamove-ctl/waiting',a.join(' '));const e=Date.now()+60000;while(fs.existsSync(w)&&Date.now()<e)Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50)}const r=spawnSync(${JSON.stringify(real)},a,{stdio:'inherit',windowsHide:true});process.exit(r.status??1)`)
  log('build: ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', src, '--outfile', join(folder, 'git.exe')], 240000).slice(-200)); const v = q.sh(join(folder, 'git.exe'), ['--version']); log(`waiting Git: ${v}, real ${real}`); if (!/git version/.test(v)) setup('the waiting Git does not work'); return folder }
/** #86966: the undo of a move that was cut off keeps what is saved in the new folder meanwhile */
export async function runUndo(more = false, parts = null) {
  if (parts) wantedParts = parts
  app(); FULL = []; NAMES = more === 'held' ? ['m-back', 'm-cut', 'm-stop', 'm-gone', 'm-ctl'] : more ? ['m-gone', 'm-fail', 'm-stop', 'm-ctl'] : ['m-back', 'm-cut', 'm-gone', 'm-commit', 'm-ctl']; const before = {}, normal = OFF, text = (...path) => { try { return readFileSync(join(...path), 'utf8') } catch (e) { return e.code } }, W = 'C:\\qamove-ctl\\wait'
  try { await prepare(); if (more !== 'held') log('many files ' + bash(`cd ${oldLinux('m-gone', 'a')} && mkdir many zzz && for i in $(seq 1 4000); do echo "file $i" > many/f$i.txt; done && echo last > zzz/last.txt && git add -A && git -c user.name=qa -c user.email=qa@example.invalid commit -qm many && git ls-files | wc -l`)); for (const name of NAMES) before[name] = await look(name) } catch (error) { log('RESULT prepare: ' + (error.stack ?? error)); await q.shot('threw-prepare').catch(() => ''); return endRun() }
  const alive = async () => { OFF = normal; if (!Array.isArray(await js('return [1]').catch(() => null))) { await kill(); await start('start again') } }, over = (name) => until(name + ' undone', () => { const j = journalOf(name); return !j || j.phase === 'left' })
  const full = new Map(), begun = (dir) => { const n = ['.', 'many', 'zzz'].reduce((sum, x) => { try { return sum + readdirSync(join(dir, x)).length } catch { return sum } }, 0); if (!full.has(dir)) full.set(dir, n); return n < full.get(dir) }
  const kept = async (title, name, targets, files, whole) => {
    const j = journalOf(name), now = newFolder(targets.a), rec = recordOf(name, targets.a), notice = String(await settings(name)); await q.shot(title.replace(/\W+/g, '-') + '-notice'); await q.leaveSettings().catch(() => ''); const tree = git(targets.a, 'rev-parse', '--is-inside-work-tree'), old = oldGit(name, 'a'); log(`${title}: journal ${J([j?.phase, j?.worktrees])}; new folder ${J(now, 2500)}; record ${J(rec)}; notice ${notice}`)
    verdict(title, { 'the user\'s files are there with their text': files.every(([f, t]) => text(targets.a, f).includes(t)), 'the old folder has its branch': old[0] === before[name].git.a[0] && old[1] === before[name].git.a[1], 'the old folder has every file as before': oldDisk(name, 'a') === before[name].old.a, 'the other worktree is back': J(oldGit(name, 'b')) === J(before[name].git.b) && oldDisk(name, 'b') === before[name].old.b, 'the new folder is still a worktree': tree === 'true' && !!rec && rec.locked === null, 'git status works in it': !/fatal|\[exit/.test(git(targets.a, 'status', '--porcelain')), ...(whole ? { 'with every committed file': now?.missing.length === 0 } : {}), 'the notice names it': notice.replaceAll('\\', '/').includes(`${name}-a`) && /kept the new folder/.test(notice) })
    if (!whole) { const n = now?.missing.length; log(`REPORT ${title}: ${n} committed files are gone from the new folder; restore says ${git(targets.a, 'checkout', '--', 'many').slice(0, 200) || 'ok'}, then missing ${newFolder(targets.a)?.missing.length}`) } }
  if (more === 'held') {
    const { spawn } = await import('node:child_process')
    // a program that keeps `file` open for writing, and saves and closes it `ms` after the first other file is gone
    const program = async (dir, file, ms, wait = true) => { const F = join(dir, file), ready = `C:\\qamove-ctl\\open-${ms}`, said = `C:\\qamove-ctl\\said-${ms}`, sign = ['.git', '.gitignore', 'a.txt', 'work.txt'].filter((x) => x !== file).map((x) => `[IO.File]::Exists('${join(dir, x)}')`).join(' -and ')
      spawn('pwsh', ['-NoProfile', '-Command', `$e=[Diagnostics.Stopwatch]::StartNew();while(-not((${sign}) -and [IO.File]::Exists('${F}')) -and $e.ElapsedMilliseconds -lt 120000){};$f=$null;while(-not $f -and $e.ElapsedMilliseconds -lt 125000){try{$f=[IO.File]::Open('${F}','Open','ReadWrite','ReadWrite')}catch{}};Set-Content '${ready}' ok;$w=[Diagnostics.Stopwatch]::StartNew();while((${sign}) -and $w.ElapsedMilliseconds -lt 90000){};$seen=$w.ElapsedMilliseconds;[Threading.Thread]::Sleep(${ms});$null=$f.Seek(0,'End');$b=[Text.Encoding]::UTF8.GetBytes("MINE-HELD\n");$f.Write($b,0,$b.Length);$f.Dispose();Set-Content '${said}' "$seen ms until the first other file was gone, there after closing: $([IO.File]::Exists('${F}'))"`], { stdio: 'ignore', windowsHide: true })
      if (wait && !await until('the program holds the file', () => existsSync(ready), 30000)) setup('the file is not held'); return async () => { await until('the program saved', () => existsSync(said), 100000); const t = text(said).trim(); log(`program ${file}, ${ms} ms: ${t}`); return Number(t.split(' ')[0]) < 89000 } }
    for (const [name, file, ms] of [['m-back', 'work.txt', 100], ['m-cut', 'a.txt', 250]]) await part(`8 ${file} held open, saved and closed ${ms} ms into the undo`, async () => {
      await alive(); const targets = await dieAt(name, 'a'), saw = await program(targets.a, file, ms); await start('start with the file held open'); const during = await saw(); await sleep(3000); await over(name); if (!during) log('NOTE no other file was removed while this one was held: the save came after the undo gave up'); await kept(`${file} saved and closed ${ms} ms into the undo`, name, targets, [[file, 'MINE-HELD']], false) })
    await part('9 the second checkout fails, a held file is saved and closed during the undo', async () => {
      await alive(); const name = 'm-stop', { request, targets } = await ask(name); holdAt(targets.b, 'fail'); const saw = await program(targets.a, 'work.txt', 180, false); await sleep(4000); const a = await move(name, request), tried = reached(targets.b), during = await saw(), held = existsSync('C:\\qamove-ctl\\open-180'); release(); log(`tried ${tried}, held ${held}, seen ${during}, answer ${J(a)}`); if (!held) setup('the file was never held'); await sleep(3000)
      await kept('failed move, a held file saved during the undo', name, targets, [['work.txt', 'MINE-HELD']], false) })
    await part('10 a junction in an ignored place of the new folder', async () => {
      await alive(); const name = 'm-gone', targets = await dieAt(name, 'a'), far = 'C:\\qamove-target'; mkdirSync(join(far, 'deep'), { recursive: true }); writeFileSync(join(far, 'mine.txt'), 'MINE'); writeFileSync(join(far, 'deep', 'mine.txt'), 'MINE'); const top = join(targets.a, 'ignored'), link = existsSync(top) ? join(top, 'link') : top; symlinkSync(far, link, 'junction'); if (text(link, 'mine.txt') !== 'MINE') setup('no junction'); log(`status ${J(git(targets.a, 'status', '--porcelain', '--ignored'))}`)
      await start('start with the junction'); await over(name); await sleep(3000); log(`journal ${J(journalOf(name) ?? null)}; new folder ${J(existsSync(targets.a) ? readdirSync(targets.a) : null)}, link there ${existsSync(link)}`); verdict('a junction in the new folder: what it points to stays', { 'both files are there': text(far, 'mine.txt') === 'MINE' && text(far, 'deep', 'mine.txt') === 'MINE', 'the old folder has its branch': oldGit(name, 'a')[0] === before[name].git.a[0], 'the old folder has every file as before': oldDisk(name, 'a') === before[name].old.a }) })
    return endRun()
  }
  if (more) {
    await part('5 killed during the removal', async () => {
      await alive(); const name = 'm-gone', targets = await dieAt(name, 'a'), count = () => { try { return readdirSync(join(targets.a, 'many')).length } catch { return 0 } }, all = count(); q.hold('qarun'); const starting = q.startApp(TAG, OFF).catch(String); let at = null; for (const t = Date.now(); Date.now() - t < 100000; await new Promise((done) => setImmediate(done))) if (begun(targets.a)) { try { process.kill(Number(String(readFileSync(join(q.tmp, 'app.pid'), 'utf8')).trim())) } catch (e) { log('kill ' + e.message) } at = Date.now() - t; break }
      await kill(); await starting; const left = count(); log(`killed ${at} ms after the start, ${left} of ${all} files left, journal ${journalOf(name)?.phase}, old ${J(oldGit(name, 'a'))}, records ${J(records(name))}`); const mid = left > 0 && !!journalOf(name); if (mid) verdict('killed during the removal: the old folder has every file', { same: oldDisk(name, 'a') === before[name].old.a }); await start('start after the kill'); await over(name); log(`journal ${J(journalOf(name) ?? null)}`); await returned(`killed during the removal${mid ? '' : ' (TOO LATE, the undo was over)'}, next start: undone`, name, before[name], targets) })
    await part('6 the second checkout fails, nothing touched', async () => {
      await alive(); const name = 'm-stop', { request, targets } = await ask(name); holdAt(targets.b, 'fail'); const answer = await move(name, request), tried = reached(targets.b); release(); verdict('failed move, nothing touched', { 'the second checkout was tried': tried, 'not-moved': answer.outcome === 'not-moved', 'both put back': answer.worktrees?.length === 2 && answer.worktrees.every((x) => x.outcome === 'put-back') }); await returned('failed move, nothing touched', name, before[name], targets) })
    await part('7 the second checkout fails, saved during the undo', async () => {
      await kill(); OFF = { ...normal, PATH: `${waitingGit()};${q.bin};${process.env.PATH}` }; await start('start with the waiting Git'); const name = 'm-fail', { request, targets } = await ask(name); holdAt(targets.b, 'fail'); let done = false; const answer = move(name, request).finally(() => { done = true }); for (const t = Date.now(); Date.now() - t < 60000 && !done && !existsSync(targets.b); await new Promise((next) => setTimeout(next, 5))); writeFileSync(W, 'ls-tree'); const held = await until('the undo waits for Git', () => done || existsSync('C:\\qamove-ctl\\waiting'), 60000) && !done; log(`held ${held} at ${text('C:\\qamove-ctl\\waiting')}`); if (held) { writeFileSync(join(targets.a, 'mine.txt'), 'MINE-NEW'); appendFileSync(join(targets.a, 'work.txt'), 'MINE-EDIT\n') } rmSync(W, { force: true }); const a = await answer; release(); if (!held) setup('the undo was never held ' + J(a)); await sleep(3000)
      verdict('failed move, saved during the undo: the answer', { 'not-moved': a.outcome === 'not-moved', 'names the kept folder': a.worktrees?.some((x) => x.outcome === 'left' && x.hasNewFolder && x.branchIsBack) }); await kept('failed move, saved during the undo', name, targets, [['mine.txt', 'MINE-NEW'], ['work.txt', 'MINE-EDIT']], true) })
    return endRun()
  }
  await part('1 nothing changed', async () => { await alive(); const name = 'm-back', targets = await dieAt(name, 'a'); if (globalThis.QA_REST) { log(`resting ${globalThis.QA_REST} ms before the start`); await sleep(globalThis.QA_REST) } await start('start after the crash'); await settledBack(name); await returned('undo with nothing changed', name, before[name], targets) })
  if (globalThis.QA_REST) await part('1b a file made read-only after the crash', async () => { await alive(); const name = 'm-cut', targets = await dieAt(name, 'a'), F = join(targets.a, 'a.txt'); chmodSync(F, 0o444); log(`read-only ${(statSync(F).mode & 0o200) === 0}`); await start('start with the read-only file'); await sleep(8000); await over(name); log(`REPORT read-only: journal ${J(journalOf(name)?.phase ?? null)}, new folder ${J(newFolder(targets.a), 1500)}`); verdict('a read-only file: the old folder is complete', { 'every file as before': oldDisk(name, 'a') === before[name].old.a, 'its branch': oldGit(name, 'a')[0] === before[name].git.a[0], 'Orca runs': Array.isArray(await js('return [1]')) }) })
  await part('2 saved while the undo waits for Git', async () => {
    await alive(); const name = 'm-cut', targets = await dieAt(name, 'a'); OFF = { ...normal, PATH: `${waitingGit()};${q.bin};${process.env.PATH}` }; writeFileSync(W, `status|${name}-a`); q.hold('qarun'); const starting = q.startApp(TAG, OFF).catch(String); const held = await until('Git asked for the status', () => existsSync('C:\\qamove-ctl\\waiting'), 60000); log('Git waits at ' + text('C:\\qamove-ctl\\waiting')); if (held) { writeFileSync(join(targets.a, 'mine.txt'), 'MINE-NEW'); appendFileSync(join(targets.a, 'work.txt'), 'MINE-EDIT\n') } rmSync(W, { force: true }); log('start ' + await starting); if (!held) setup('Git was never held'); await sleep(8000); await over(name); await kept('saved while the undo waits for Git', name, targets, [['mine.txt', 'MINE-NEW'], ['work.txt', 'MINE-EDIT']], true); await kill(); OFF = normal; await start('second start'); verdict('saved while the undo waits, second start', { 'the user\'s files are still there': text(targets.a, 'mine.txt') === 'MINE-NEW' && text(targets.a, 'work.txt').includes('MINE-EDIT') }) })
  await part('3 saved during the removal', async () => {
    await alive(); const name = 'm-gone', targets = await dieAt(name, 'a'); if (!existsSync(join(targets.a, 'zzz', 'last.txt'))) setup('no many files'); q.hold('qarun'); const starting = q.startApp(TAG, OFF).catch(String); let at = null, there = null; for (const t = Date.now(); Date.now() - t < 100000; await new Promise((done) => setImmediate(done))) if (begun(targets.a)) { at = Date.now() - t; there = existsSync(join(targets.a, 'zzz', 'last.txt')); if (there) { try { appendFileSync(join(targets.a, 'zzz', 'last.txt'), 'MINE-EDIT\n'); writeFileSync(join(targets.a, 'zzz', 'mine.txt'), 'MINE-NEW') } catch (e) { there = e.code } } break }
    log(`first file gone after ${at} ms, last file there ${there}; start ${await starting}`); if (there !== true) setup('the removal was over before the save'); await sleep(8000); await over(name); await kept('saved during the removal', name, targets, [['zzz/mine.txt', 'MINE-NEW'], ['zzz/last.txt', 'MINE-EDIT']], false) })
  await part('4 a file held open all the time', async () => {
    await alive(); const name = 'm-commit', targets = await dieAt(name, 'a'), F = join(targets.a, 'work.txt'), was = text(F), { spawn } = await import('node:child_process'), go = 'C:\\qamove-ctl\\file-held', holder = spawn('pwsh', ['-NoProfile', '-Command', `$f=[IO.File]::Open('${F}','Open','Read','ReadWrite');Set-Content '${go}' ok;Start-Sleep 900`], { stdio: 'ignore', windowsHide: true }); if (!await until('the file is held', () => existsSync(go), 30000)) setup('the file is not held')
    await start('start with the file held open'); await sleep(8000); await over(name); await kept('a file held open: the undo ends and keeps the folder', name, targets, [['work.txt', was.trim()]], false)
    holder.kill(); await sleep(2000); await kill(); await start('start once the file is free'); await sleep(15000); verdict('the file is free, next start: the folder is left alone', { 'the file is there, unchanged': text(F) === was, 'the old folder has every file as before': oldDisk(name, 'a') === before[name].old.a, 'Orca runs': Array.isArray(await js('return [1]')) }) })
  await endRun() }
/** #87284, way 1: the bridge is off and a user goes the whole way from the strip of the offline workspace to the Windows drive, by clicks */
export async function runWays(kind) {
  app(); const name = 'm-go'; FULL = [name]; NAMES = [name, 'm-ctl']; const title = 'way 1 ' + kind, viaMain = /^main-/.test(kind), agent = /^agent/.test(kind), runs = () => q.running().split(',').includes('qarun'), says = {}
  const buttonOf = (text) => `[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&!b.disabled&&b.innerText.trim()===${JSON.stringify(text)}).pop()`
  const flat = `t=>t.replace(/\\s*\\n+\\s*/g,' | ')`
  const see = async (what) => { await sleep(500); await q.shot(`${kind}-${what}`.replace(/\W+/g, '-')); const now = await js(`const f=${flat},p=[...document.querySelectorAll('main,[role=main],[data-settings-section]')].filter(e=>e.offsetParent).map(e=>f(e.innerText)),page=p.find(t=>/Project runtime/.test(t))||p[0]||f(document.body.innerText),at=Math.max(0,page.search(/Project runtime/)),s=[...document.querySelectorAll('[data-wsl-bridge-offline-strip]')].find(e=>e.offsetParent);return {strip:s?f(s.innerText):null,dialog:[...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>f(e.innerText).slice(0,2500)).pop()??null,page:page.slice(at,at+2200),toasts:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>f(e.innerText))}`); log(`SCREEN ${what}: ${J(now, 6000)}`); return now }
  const has = (text) => js(`return !!${buttonOf(text)}`), press = async (text, ms = 6000) => { const c = await q.click(q.rect(buttonOf(text))); log(`press ${text}: ${c}`); if (/NOT FOUND/.test(c)) { await see('no button ' + text); setup('no button ' + text) } await sleep(ms) }
  const card = async (what) => { for (let i = 0; i < 25 && !await has('Check again') && !await has('Move to Windows…') && !await has('Start qarun'); i++) { if (await has('Check if they can move')) await press('Check if they can move', 8000); else if (i === 5 && await has('Use Git for Windows')) await press('Use Git for Windows', 8000); await sleep(1000) } return see(what) }
  const fromStrip = async () => { await open(oldFolder(name, 'a')); await sleep(3000); const s = await see('strip'); await press('Move to your Windows drive…', 5000); return [s, await card('settings card')] }
  const again = async (what) => { await press(await has('Check again') ? 'Check again' : await has('Check if they can move') ? 'Check if they can move' : 'Use Git for Windows', 12000); return card(what) }
  const disk = () => J([both((end) => oldDisk(name, end)), both((end) => oldGit(name, end)), records(name), refs(name), mainFiles(name)], 1e7), CHATS = `(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).filter(t=>t.contentType==='agent-session')`
  const c = 'git -c user.name=qa -c user.email=qa@example.invalid'
  try {
    const runsOn = (r) => js(`const p=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.name));await g().updateProject('repo:'+p.id,{localWindowsRuntimePreference:A.r});await zz(3000);return p.id`, { name, r }); await prepare(); if (kind === 'chat') { log('project runs on Windows while the chat begins ' + await runsOn({ kind: 'windows-host' })); await js(`await g().updateSettings({experimentalWslHosts:false});await zz(4000);return 1`); log('project ' + J(await js(`return g().projects.map(p=>[p.id,p.localWindowsRuntimePreference])`).catch(String))); await open(oldFolder(name, 'a')); for (let i = 0; i < 4 && !await js(`return ${CHATS}.length`); i++) { log('new chat ' + J(await q.newChat('turn-1 kept'), 700)); await sleep(4000); if (!await js(`return ${CHATS}.length`)) { log('why no chat ' + J(await js(`return [...document.querySelectorAll('[data-agent-launch-card] button,[data-agent-launch-card] [title],[data-agent-launch-card] [aria-description]')].map(e=>[e.innerText,e.title,e.getAttribute('aria-label'),e.getAttribute('aria-description'),e.disabled])`), 1500)); await q.shot('no-chat-' + i); await q.esc() } } if (!await js(`return ${CHATS}.length`)) setup('no chat'); await sleep(8000); await js(`await g().updateSettings({experimentalWslHosts:true});await zz(3000);return 1`); log('project back in the distro ' + await runsOn({ kind: 'wsl', distro: 'qarun' })); log('chat ' + J(await js(`return ${CHATS}.map(t=>[t.id,t.customLabel||t.label])`)) + ' ' + bash(`cd ${oldLinux(name, 'a')} && git status --porcelain`)); bash(`cd ${oldLinux(name, 'a')} && git checkout -q -- . && git clean -fdq`) }
    if (agent) await hooksOn(); await terminal(oldFolder(name, 'a')).catch((e) => log(e.message)); let agentTab = null
    const claudes = () => bash(`ps -eo pid,tty,etimes,args | grep '[c]laude' | grep -v 'bash -\\|ps -eo' | cut -c1-160`), asleep = () => js(`const s=g().sleepingAgentSessionsByPaneKey||{};return Object.entries(s).map(([k,v])=>[k,v.agentType||v.agent||null,v.worktreeId])`).catch(String)
    if (agent) { agentTab = await js(`const id=g().activeWorktreeId,t=g().createTab(id);await zz(2000);if(t?.id)g().setActiveTab?.(t.id);await zz(9000);return t?.id??null`); for (let i = 0; i < 30 && !PROMPT.test(String(await screen())); i++) await sleep(1000); await enter('QA_TTY_AGENT=1 claude'); for (let i = 0; i < 30 && !/READY/.test(String(await screen())); i++) await sleep(1000); await sleep(8000); await q.shot('agent-before'); log(`agent tab ${agentTab}: ${J(String(await screen()).slice(-400))}\n${claudes()}\nasleep ${J(await asleep())}; ${J(await js(`return (g().tabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.id,t.title])`))}`); if (!claudes()) setup('the agent does not run'); if (!(await agentSaved()).length && kind === 'agent-asleep') setup('no saved agent session'); await sleep(4000) }
    if (kind === 'packed') {
      await saved(); await sleep(8000); const was = await look(name); log('settings ' + await settings(name)); const c = await card('settings card'); verdict(`${title}: the move is offered`, { 'Move to Windows…': await has('Move to Windows…') }); if (!await has('Move to Windows…')) setup('not offered ' + J(c.page)); const { targets } = await ask(name); await press('Move to Windows…'); await see('confirmation')
      audit(); const asked = Date.now(), back = await ownRestart(`${title}: Move and restart`, () => q.click(q.rect(buttonOf('Move and restart')))), lost = globalThis.PAGE_LOST; verdict(`${title}: Orca comes back by itself and stays`, { 'a new main process, still there 45 s later': back })
      processRecords(asked - 2000); const done = await finished(name); log(`journal finished ${done}, page lost ${lost}`); if (lost) { log('looked at after a start by the script'); log(killAll()); await sleep(4000); await start('start by the script') } else { await sleep(10000); await see('after its own restart') }
      verdict(`${title}: finished by the restart itself`, { 'journal finished before the script did anything': done }); await moved(`${title}: moved${lost ? ', seen after a second start' : ', seen in the Orca that came back'}`, name, was, targets); await see('at the end'); throw new Error('SETUP: end of the packed case, no fault')
    }
    const state = await known(name); await saved(); log('quit ' + String(await q.quitApp().catch(String)).slice(0, 80)); if (agent) { await sleep(4000); log('after the quit:\n' + claudes()) } if (kind === 'agent-running') { log('the terminal host stays, as after a normal quit'); release() } else await kill(); if (agent) { log('at the next start:\n' + claudes()); const F = oldLinux(name, 'a'); log('git before the check: ' + bash(`cd ${F} && git status --porcelain && git diff | head -20 && git checkout -q -- . && git clean -fdq && echo now: && git status --porcelain && git log --oneline -2`)) }
    if (kind === 'dirty' || viaMain) bash(`echo new > ${oldLinux(name, 'a')}/new.txt`)
    if (kind === 'submodule') log('submodule ' + bash(`git init -q -b main /home/u/subsrc && cd /home/u/subsrc && echo s > s.txt && git add -A && ${c} commit -qm s; cd ${oldLinux(name, 'a')} && git -c protocol.file.allow=always submodule --quiet add /home/u/subsrc lib && ${c} commit -qm lib; git status --porcelain; git log --oneline -2`))
    if (kind === 'locked') log('lock ' + bash(`git -C ${ROOT.replace('C:\\', '/mnt/c/')}/${name} worktree lock ${oldLinux(name, 'a')}; git -C /mnt/c/qamove/${name} worktree list`))
    if (kind === 'inside') log('inner ' + bash(`cd ${oldLinux(name, 'a')} && git worktree add -q -b inner ${oldLinux(name, 'a')}/ignored/inner && git worktree list && git status --porcelain`))
    const shape = () => ({ state, old: both((end) => oldDisk(name, end)), git: both((end) => oldGit(name, end)), records: records(name), refs: refs(name), main: mainFiles(name) }); let before = shape(); const disk0 = disk()
    asPrerelease(); OFF = { ...OFF, ORCA_QA_WSL_BRIDGE_OFFLINE: 'on' }; if (kind === 'stopped') { log('stop ' + await q.stopDistro('qarun')); await step('start with WSL folders offline, distro stopped', () => q.startApp(TAG, OFF)); await sleep(9000) } else await start('start with WSL folders offline')
    if (await js('return g().wslBridgeOffline===true') !== true) setup('WSL folders are not offline')
    const [strip, first] = await fromStrip(); verdict(`${title}: strip`, { 'offers the move': /Move to your Windows drive/.test(strip.strip ?? ''), ...(kind === 'stopped' ? { 'strip, settings and check start nothing': !runs(), 'offers Start qarun': await has('Start qarun') } : {}) })
    if (kind === 'stopped') { await sleep(20000); verdict(`${title}: 20 s on the settings page`, { 'still stopped': !runs() }); await press('Start qarun', 20000); q.hold('qarun'); await card('after Start'); verdict(`${title}: Start`, { 'the distro runs': runs() }) }
    const DIRTY_TEXT = /Has uncommitted changes\./, EXPECT = { 'main-commit': DIRTY_TEXT, 'main-stash': DIRTY_TEXT, submodule: /Uses submodules/, dirty: /Has uncommitted changes\. Commit or stash them first\./, chat: /Close these chats first/, locked: /Locked with git worktree lock\. Unlock it first\./, inside: /Another workspace is inside its folder: / }[kind]
    if (EXPECT) {
      verdict(`${title}: refused`, { 'expected text': EXPECT.test(first.page), 'names the workspace': first.page.includes(oldLinux(name, 'a')), 'no Move button': !await has('Move to Windows…'), 'has Check again': await has('Check again') }); if (kind === 'chat') says.names = (first.page.match(/Close these chats first[^|]*/) ?? [''])[0]
      const second = await again('checked again, not solved'); verdict(`${title}: still refused, nothing changed on disk`, { 'same text': EXPECT.test(second.page), 'disk, branches and records as before': disk() === disk0 })
      if (kind === 'dirty') {
        await open(oldFolder(name, 'a')); await sleep(4000); await see('workspace'); const tabs = await js(`const id=g().activeWorktreeId,n=(g().tabsByWorktree[id]||[]).length;const t=g().createTab(id);await zz(12000);if(t?.id)g().setActiveTab?.(t.id);await zz(3000);return [n,(g().tabsByWorktree[id]||[]).length]`).catch(String); const text = String(await screen()), prompt = PROMPT.test(text); log(`Orca's own terminal while offline: tabs ${J(tabs)}, prompt ${prompt}, screen ${J(text.slice(-500))}`); await see('new terminal while offline')
        if (prompt) { await enter(`git add new.txt && ${c} commit -qm in-orca && echo COMMITTED`); log('after the commit in Orca ' + J(String(await screen()).slice(-600))) }
        const inTerminal = bash(`cd ${oldLinux(name, 'a')} && git status --porcelain`) === ''; const sc = await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('source-control');await zz(9000);return {files:(g().gitStatusByWorktree?.[g().activeWorktreeId]||[]).map(x=>x.path),panel:[...document.querySelectorAll('aside,[data-right-sidebar],[role=complementary]')].filter(e=>e.offsetParent).map(e=>(${flat})(e.innerText).slice(0,700)),buttons:[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/commit|stage|stash/i.test(b.innerText+(b.getAttribute('aria-label')||''))).map(b=>(b.innerText.trim()||b.getAttribute('aria-label'))+(b.disabled?' [off]':''))}`).catch(String); await see('source control while offline'); log('SOURCE CONTROL ' + J(sc, 3000)); log(`REPORT 1c: commit possible in Orca's terminal ${inTerminal}; Source Control lists ${J(sc?.files)} with buttons ${J(sc?.buttons)}`)
        if (!inTerminal) log('commit in a plain WSL terminal ' + bash(`cd ${oldLinux(name, 'a')} && git add new.txt && ${c} commit -qm by-hand && git status --porcelain && git log --oneline -2`))
      }
      if (viaMain) {
        if (kind === 'main-stash') { bash('pkill -x sleep'); log('stop ' + await q.stopDistro('qarun')); await sleep(30000); log(`30 s after the stop: runs ${runs()}`) } const ran = runs(), openedFrom = Date.now()
        await open(main(name)); log(`main workspace opened, distro ran before ${ran}, now ${runs()}`); await see('main workspace'); const count = () => js(`return (g().tabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.id,t.title])`), was = await count()
        log('New tab: ' + await q.click(q.rect(`[...document.querySelectorAll('button[aria-label="New tab"]')].filter(b=>b.getClientRects().length).pop()`))); await sleep(2500); await see('new tab menu'); log('Terminal entry: ' + await q.click(q.rect(`[...document.querySelectorAll('[role=menuitem],[role=option]')].filter(e=>e.getClientRects().length).find(e=>/^(New )?terminal/i.test(e.innerText.trim()))`)).catch(String)); await sleep(9000)
        if ((await count()).length <= was.length) { log('no new terminal by click, made by the script'); await js(`const t=g().createTab(g().activeWorktreeId);await zz(1500);if(t?.id)g().setActiveTab?.(t.id);await zz(9000);return 1`) }
        let prompt = false; for (let i = 0; i < 40 && !(prompt = PROMPT.test(String(await screen()))); i++) await sleep(1000); log(`terminal tabs ${J(was)} -> ${J(await count())}; prompt ${prompt} after ${Date.now() - openedFrom} ms; runs ${runs()}; screen ${J(String(await screen()).slice(-600))}`); await see('terminal in the main workspace')
        if (prompt) { await enter('echo "SHELL $WSL_DISTRO_NAME $(uname -r)"; pwd'); await enter(`cd '${oldLinux(name, 'a')}' && git status --short`); const st = String(await allLines()); log('in the worktree ' + J(st.slice(-700))); await enter(kind === 'main-stash' ? `${c} stash -u && echo STASH''ED` : `git add new.txt && ${c} commit -qm in-main && echo COMMIT''TED`); await sleep(2000); const text = String(await allLines()); log('after it ' + J(text.slice(-900))); await see('after the commit or stash')
          verdict(`${title}: Orca's terminal in the main workspace`, { 'a shell in the distro': /SHELL qarun \S*(microsoft|WSL)/i.test(text), 'git status works there': /\?\? new\.txt/.test(st), 'the command went through': /^(STASHED|COMMITTED)/m.test(text), 'the worktree is clean': bash(`cd ${oldLinux(name, 'a')} && git status --porcelain`) === '' }) }
        else verdict(`${title}: Orca's terminal in the main workspace`, { 'a prompt appears': false }); q.hold('qarun'); log(bash(`cd ${oldLinux(name, 'a')} && git status --porcelain; git log --oneline -2; git stash list`))
      }
      if (kind === 'submodule') {
        await open(oldFolder(name, 'a')); await sleep(4000); await see('workspace with a submodule'); await press('Remove from Orca…', 4000); const d = await see('remove dialog'); log('confirm: ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].filter(b=>b.getClientRects().length&&!b.disabled&&/^(Remove|Forget)/.test(b.innerText.trim())).pop()`)).catch(String)); await sleep(9000); await see('after Remove'); log(`listed now ${J((await known(name))?.worktrees)}; git says ${bash(`git -C ${ROOT.replace('C:\\', '/mnt/c/')}/${name} worktree list`)}`); await open(oldFolder(name, 'b')); await sleep(3000); await see('strip of the other'); await press('Move to your Windows drive…', 5000); let l = await card('card after Remove'); if (await has('Check again')) l = await again('checked again after Remove'); log(`REPORT submodule: dialog ${J(d.dialog, 700)}; still blocked ${EXPECT.test(l.page)}; Move button ${await has('Move to Windows…')}; ${J(l.page, 2300)}`); verdicts.push(`REPORT submodule still blocked after Remove from Orca: ${EXPECT.test(l.page)}`); log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
      }
      if (kind === 'chat') {
        await open(oldFolder(name, 'a')); await sleep(3000); const t = await js(`const t=${CHATS}[0];if(!t)return null;g().setActiveUnifiedTab?.(t.id);g().setActiveTabType?.('agent-session');await zz(4000);return [t.id,t.customLabel||t.label]`).catch(String); log('chat tab offline ' + J(t)); await see('chat while offline'); const label = String(t?.[1] ?? ''), x = await q.click(`const l=${JSON.stringify(label)},tab=[...document.querySelectorAll('[role=tab],[data-tab-id]')].filter(e=>e.offsetParent&&e.innerText.includes(l.slice(0,14))).pop();if(!tab)return null;const b=[...tab.querySelectorAll('button')].concat([...(tab.parentElement?.querySelectorAll('button')||[])]).find(b=>/close/i.test(b.getAttribute('aria-label')||b.title||''));if(!b)return null;const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`).catch(String); await sleep(5000); await see('after the click on the close button'); let left = await js(`return ${CHATS}.length`); log(`close button: ${x}, chats left ${left}`); says.closed = left === 0
        if (left) { log('Ctrl+W ' + J(await (async () => { const k = await q.win(); await k.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: 2 }); await k.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'w', code: 'KeyW', windowsVirtualKeyCode: 87, modifiers: 2 }); k.close() })())); await sleep(4000); left = await js(`return ${CHATS}.length`); says.closed = left === 0; await see('after Ctrl W') }
        if (left) { log('closed by the script'); await js(`for(const t of ${CHATS})g().closeUnifiedTab(t.id,{recordClose:'user'});await zz(2000);return 1`) } verdict(`${title}: a user can close the chat while offline`, { closed: says.closed }); await sleep(12000)
      }
      if (kind === 'locked') log('unlock ' + bash(`git -C /mnt/c/qamove/${name} worktree unlock ${oldLinux(name, 'a')}`)); if (kind === 'inside') log('inner removed ' + bash(`git -C ${oldLinux(name, 'a')} worktree remove ${oldLinux(name, 'a')}/ignored/inner; git -C ${oldLinux(name, 'a')} branch -D inner; git -C ${oldLinux(name, 'a')} worktree list`))
      before = shape(); if (viaMain) before.state = { ...state, terminals: state.terminals.map(([w, n]) => [w, same(w, main(name)) ? n + 1 : n]) }; if (kind === 'dirty' || kind === 'chat' || viaMain) await fromStrip(); else await again('checked again, solved'); if (!await has('Move to Windows…')) await again('checked once more'); verdict(`${title}: solved, the move is offered`, { 'Move to Windows…': await has('Move to Windows…') })
    }
    if (agent) {
      log(`start with the bridge off:\n${claudes()}\nasleep ${J(await asleep())}`); await press('Move to Windows…'); await see('agent: confirmation'); await press('Move and restart', 9000); const no = await see('agent: after Move and restart'), said = J([no.dialog, no.page, no.toasts], 9000); log('says ' + J(said.match(/[^|"]*(agent|terminal|chat)[^|"]*(first|moved)[^|"]*/gi)))
      verdict(`${title}: refused`, { 'expected text': /An agent is running or asleep in [^|]*\. Close it first\./.test(said), 'names the workspace': said.includes(`asleep in ${oldLinux(name, 'a')}`), 'nothing planned': !journalOf(name), 'Orca still runs': Array.isArray(await js('return [1]').catch(() => null)), 'disk, branches and records as before': disk() === disk0 })
      await q.esc().catch(() => ''); await sleep(1500); await open(oldFolder(name, 'a')); await sleep(4000); const T = `(g().tabsByWorktree[g().activeWorktreeId]||[])`, left = () => js(`return ${T}.some(t=>t.id===A.t)`, { t: agentTab }); log('tabs offline ' + J(await js(`return ${T}.map(t=>[t.id,t.title])`)) + ' agent tab there ' + await left()); const el = `[...document.querySelectorAll('[data-tab-id]')].filter(e=>e.getClientRects().length).find(e=>e.dataset.tabId===${JSON.stringify(agentTab)}||(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).some(u=>u.id===e.dataset.tabId&&u.entityId===${JSON.stringify(agentTab)}))`
      log('click the tab: ' + await q.click(q.rect(el)).catch(String)); await sleep(4000); await see('agent tab while offline'); log('its close button: ' + await q.click(q.rect(`${el}?.querySelector('button[aria-label^="Close tab"]')`)).catch(String)); await sleep(3000); const asks = await see('after the close button'); if (asks.dialog) { log('confirm: ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].filter(b=>b.getClientRects().length&&!b.disabled&&/^(Close|End|Stop|Terminate)/.test(b.innerText.trim())).pop()`)).catch(String)); await sleep(4000) }
      const closed = !await left(); if (!closed) { log('closed by the script'); await js(`await g().closeTab?.(A.t);await zz(3000);return 1`, { t: agentTab }).catch((e) => log(e.message)) } await sleep(8000); log(`after closing:\n${claudes()}\nasleep ${J(await asleep())}`); verdict(`${title}: a user can close the agent's tab while offline`, { closed, 'the agent has ended': !claudes() }); before = shape(); before.state = { ...state, terminals: state.terminals.map(([w, n]) => [w, same(w, oldFolder(name, 'a')) ? n - 1 : n]) }; await fromStrip(); if (!await has('Move to Windows…')) await again('checked again after closing')
    }
    const { targets } = await ask(name); await press('Move to Windows…'); const box = await see('confirmation'), win = (s) => String(s).replaceAll('/', '\\'); verdict(`${title}: confirmation`, { 'old and new path of both': ENDS.every((end) => box.dialog?.includes(oldLinux(name, end)) && win(box.dialog).includes(win(targets[end]))), ...(kind === 'chat' ? { 'names the closed chat': /closed chat/.test(box.dialog ?? '') } : {}) })
    await press('Move and restart', 2000); await see('right after the click'); await comesBack(name); log(killAll()); await sleep(4000); await start('start after the move'); await finished(name); await sleep(10000); await moved(`${title}: moved`, name, before, targets)
    await open(targets.a); log('Git in the new folder ' + J(await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('source-control');await zz(8000);return {files:(g().gitStatusByWorktree?.[g().activeWorktreeId]||[]).map(x=>x.path),says:document.body.innerText.match(/[^\\n]*(not a git repository|fatal:|Couldn.t)[^\\n]*/gi)?.slice(0,4)??[]}`))); await see('source control after the move')
    if (kind === 'chat') {
      const row = `[...document.querySelectorAll('[role=button],button,li,[role=row],[role=option]')].filter(e=>e.offsetParent&&/turn-1/.test(e.innerText)&&e.getBoundingClientRect().left>innerWidth/2).pop()`; await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('vault');await zz(8000);return 1`); await see('Agent history after the move'); const listed = await js(`return !!${row}`); log('row ' + J(await js(`return (${flat})(${row}?.innerText??'')`))); const go = await q.click(q.rect(row)).catch(String); await sleep(12000); await see('chat opened from Agent history'); const read = await js(`return /turn-1 kept/.test(document.body.innerText)`), said = await q.say('turn-2 later', 9000).catch(String); await sleep(12000); await see('after a new message'); const answer = await js(`return (document.body.innerText.match(/Finished turn-2[^\\n]*/g)||[]).length`); log(`REPORT 1d: listed ${listed}, click ${go}, readable ${read}, message ${J(said, 500)}, answers ${answer}`); verdict(`${title}: the chat afterwards`, { 'listed in Agent history': listed, readable: read, continues: answer > 0 })
    }
  } catch (error) { const line = `RESULT ${title}: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}
