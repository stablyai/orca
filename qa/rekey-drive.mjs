// #82982: the conversion of a \\wsl.localhost\<distro>\mnt\c project to C:\ still does the same after its re-key code was split.
// Nothing in the app moves a worktree yet (rekeyMovedWorktrees has no caller), so that part is not reachable here. No agent involved
import { spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { drafts, noParent, toSecondWindow, watchRestart } from './restart-watch.mjs'
import { changes, savedTexts, snapshot, useSharePaths, whereSaved } from './saved-paths.mjs'

const { log, js, sleep, step } = q
const TAG = 'rk', ROOT = 'C:\\qarekey'
let OFF = { ORCA_WSL_MOVE_AUTO: '0' }
let DIRTY = ['', '-wt'], NEVER = false
const CONVERTED = ['u-go', 'u-kill', 'u-torn'], REFUSED = ['u-busy', 'u-inside'], LEFT = ['u-go2', 'c-ctl']
let NAMES = [...CONVERTED, ...REFUSED, ...LEFT]
const J = (value, n = 1500) => JSON.stringify(value)?.slice(0, n)
const setup = (why) => { throw new Error('SETUP: ' + why) }
const verdicts = []
function verdict(name, checks) {
  const failed = Object.entries(checks).filter(([, ok]) => ok !== true).map(([what]) => what)
  const line = `RESULT ${name}: ${failed.length ? 'FAILED ' + failed.join('; ') : 'PASS'} (${Object.keys(checks).length} checks)`
  log(line); verdicts.push(line)
}
const bash = (script) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', 'bash', '-s'], { input: script + '\n', encoding: 'utf8', timeout: 180000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const files = () => q.stateFiles(TAG).filter((file) => /\.(json|db|sqlite)$/.test(file))
/** without Orca's own journal of a conversion, which names C:\ paths on purpose */
const noJournal = () => files().filter((file) => !/wsl-drive-unc-conversions/.test(file))

// ---- folders and Git, seen from both sides
const folders = (name) => [`${ROOT}\\${name}`, `${ROOT}\\${name}-wt`]
const disk = (name) => snapshot(...folders(name))
const status = (name) => ({
  wsl: ['', '-wt'].map((end) => bash(`git -c safe.directory='*' -C /mnt/c/qarekey/${name}${end} status --porcelain -b --ignored`)),
  windows: folders(name).map((folder) => q.sh('git', ['-c', 'safe.directory=*', '-C', folder, 'status', '--porcelain', '-b', '--ignored']))
})
const LINKS = (name) => new RegExp(`^(${name}/\\.git/worktrees/[^/]+/gitdir|${name}-wt/\\.git)$`)

// ---- Orca
const known = (name) => js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.name));if(!r)return null;
  const p=(g().projects||[]).find(p=>p.sourceRepoIds?.includes(r.id));const rows=g().worktreesByRepo[r.id]||[];const own=new Set(rows.map(w=>w.id));
  return {id:r.id,path:r.path,runtime:p?.localWindowsRuntimePreference??null,
    worktrees:rows.map(w=>[w.path,w.displayName,w.comment??'']).sort(),
    files:(g().openFiles||[]).filter(f=>own.has(f.worktreeId)).map(f=>[f.filePath,f.isDirty,g().editorDrafts?.[f.id]??null]).sort(),
    terminals:rows.map(w=>[w.path.split(/[\\\\/]/).pop(),(g().tabsByWorktree[w.id]||[]).length]).sort()}`, { name })
const open = (name, end = '') => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').endsWith('/'+A.p));if(!w)return null;g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(5000);return w.id`, { p: name + end })
const screen = () => js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('\\n')`)
/** every line the terminal on screen holds, also those scrolled out of view */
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
async function terminal(name) {
  const id = await open(name); if (!id) setup('no workspace ' + name)
  await js(`if(!(g().tabsByWorktree[A.id]||[]).length)g().createTab(A.id);return 1`, { id })
  for (let i = 0; i < 40; i++) { if (/u@[^\n]*\$/.test(String(await screen()))) return id; if (i % 5 === 1 && !await screen()) log(`terminal tab in front ${await q.click(q.rect(`[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&!/a\\.txt/.test(e.innerText)&&/@|Terminal|bash/i.test(e.innerText))`))}`); await sleep(1000) }
  await q.shot('no-prompt-' + name); setup('no WSL prompt in ' + name)
}
/** an open file with an unsaved edit in the main checkout and in the worktree; names, a note, and a terminal in a subfolder */
async function use(name) {
  for (const end of ['', '-wt']) {
    const id = await open(name, end); if (!id) setup(`no workspace ${name}${end}`)
    const left = await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.id===A.id);const s=w.path.includes('\\\\')?'\\\\':'/';const p=w.path+s+'a.txt';
      await g().openFile({filePath:p,relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(2500);
      const f=(g().openFiles||[]).find(f=>f.worktreeId===w.id&&f.filePath===p);if(!f)return 'NO TAB';
      if(A.dirty){g().setEditorDraft(f.id,'DRAFT-'+A.key);g().markFileDirty(f.id,true)}await g().updateWorktreeMeta(w.id,{displayName:'Named '+A.key,comment:'Note '+A.key});await zz(1000);return [f.filePath,g().editorDrafts[f.id]]`, { id, key: name + end, dirty: DIRTY.includes(end) })
    log(`${name}${end} file ${J(left)}`); if (!Array.isArray(left)) setup(`no file tab in ${name}${end}`)
  }
  await terminal(name); await enter(`cd sub; echo MARK-${name}`)
}
const saved = async (names) => {
  for (let i = 0; i < 60; i++) {
    const texts = savedTexts(files()).map(([, text]) => text), all = names.flatMap((name) => DIRTY.map((end) => `DRAFT-${name}${end}`))
    if (all.every((draft) => texts.includes(draft))) return
    await sleep(2000)
  }
  setup('the unsaved edits did not reach the disk')
}

// ---- the conversion and its journal
let journalFolder = null
const journals = () => {
  journalFolder ??= files().map(dirname).find((folder) => /wsl-drive-unc-conversions$/.test(folder)) ?? null
  if (!journalFolder) return []
  try { return readdirSync(journalFolder).filter((file) => /\.json$/.test(file)).map((file) => { const path = join(journalFolder, file); try { const text = readFileSync(path, 'utf8'); return { path, text, ...JSON.parse(text) } } catch { return { path, phase: 'unreadable' } } }) } catch { return [] }
}
const phases = () => journals().map((journal) => `${journal.phase} ${journal.rewrittenStores?.join(',') ?? ''}`.trim())
const convert = (id, accept) => js(`return await window.api.wslDriveUnc.convert({distro:'qarun',repoIds:[A.id],...(A.accept?{acceptWorktreeLinks:A.accept}:{})}).catch(e=>({outcome:'THREW '+e.message}))`, { id, accept })
/** the user agrees to the worktrees Orca names, as the dialog does */
async function agree(name) {
  const { id } = await known(name); let answer = await convert(id)
  log(`${name}: first answer ${J(answer)}`)
  if (answer?.outcome === 'confirm-worktree-links') { answer = await convert(id, answer.paths); return { ...answer, asked: true } }
  return { ...answer, asked: false }
}
const killAll = () => q.ps(`Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | ? { $_.CommandLine -match 'ud-${TAG}' } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`)
async function start(title) { q.hold('qarun'); const said = await step(title, () => q.startApp(TAG, OFF)); if (!/page up/.test(String(said))) setup('Orca did not start: ' + title); await sleep(9000) }
async function finished(ms = 120000) { for (const t = Date.now(); Date.now() - t < ms; await sleep(1000)) if (!journals().length) return true; log('journal still there: ' + J(phases())); return false }

const noCount = (place) => place.replace(/ x\d+$/, '')
const isDrive = (path) => /^C:/i.test(path), isShare = (path) => /wsl\.localhost/i.test(path)
/** everything a converted project must still have */
async function converted(title, name, before) {
  const state = await known(name), where = whereSaved(files(), name), delta = changes(before.disk, disk(name)), git = status(name)
  log(`${title}: state ${J(state, 2500)}`); log(`${title}: saved at ${J(where, 4000)}`); log(`${title}: folders ${J(delta)}`); log(`${title}: Git ${J(git, 2500)}`)
  await terminal(name).catch((error) => log(error.message)); const text = String(await allLines()); await enter('pwd'); const now = String(await screen()); await q.shot(title.replace(/\W+/g, '-')); log(`${title}: terminal ${J(now.slice(-600))}`)
  const drafts = ['', '-wt'].map((end) => `DRAFT-${name}${end}`)
  verdict(title, {
    'journal done': journals().length === 0,
    'project at C:\\': !!state && isDrive(state.path),
    'Git for Windows, terminals in the distro': state?.runtime?.kind === 'wsl' && state.runtime.git === 'windows-host' && state.runtime.distro === 'qarun',
    'both workspaces at C:\\': state?.worktrees.length === before.state.worktrees.length && state.worktrees.every(([path]) => isDrive(path)),
    'names and notes kept': J(state?.worktrees.map(([, label, note]) => [label, note]).sort()) === J(before.state.worktrees.map(([, label, note]) => [label, note]).sort()),
    'open files at C:\\': state?.files.length === 2 && state.files.every(([path]) => isDrive(path)),
    'unsaved edits kept': drafts.every((draft) => state?.files.some(([, dirty, content]) => dirty && content === draft)),
    'terminal tab kept': J(state?.terminals) === J(before.state.terminals),
    'terminal text kept': text.includes(`MARK-${name}`),
    'terminal in its folder': now.includes(`/mnt/c/qarekey/${name}/sub`),
    'no old path in the profile': where.old.length === 0,
    'new path saved': where.new.length > 0,
    'no file gone or added': delta.gone.length + delta.added.length === 0,
    'only the worktree links changed': delta.changed.length > 0 && delta.changed.every((file) => LINKS(name).test(file)),
    'Git for Windows shows the same work': J(git.windows) === J(before.git.wsl)
  })
}
/** a project nobody converted: the same in Orca, in the saved state and on disk */
async function untouched(title, name, before) {
  const state = await known(name), where = whereSaved(files(), name), delta = changes(before.disk, disk(name)), git = status(name)
  log(`${title}: state ${J(state, 1500)}; folders ${J(delta)}`)
  // Orca may write more places later; none may be lost and no other form may appear
  const forms = (saved) => J([saved.old.length > 0, saved.new.length > 0]), lost = [...before.where.old, ...before.where.new].map(noCount).filter((place) => ![...where.old, ...where.new].map(noCount).includes(place) && !/activeWorkspaceKey|activeWorktreeId/.test(place))
  if (lost.length) log(`${title}: no longer saved at ${J(lost, 2500)}`)
  verdict(title, {
    'same in Orca': J(state) === J(before.state),
    'saved under the same paths': forms(where) === forms(before.where) && !lost.length,
    'no file gone, added or changed': delta.gone.length + delta.added.length + delta.changed.length === 0,
    'same Git status on both sides': J(git) === J(before.git)
  })
}

async function prepare() {
  mkdirSync(ROOT, { recursive: true }); q.hold('qarun'); log(q.sh('git', ['--version']))
  log(bash(`G="git -c user.name=qa -c user.email=qa@example.invalid"
for r in ${NAMES.join(' ')}; do d=/mnt/c/qarekey/$r; mkdir -p $d/sub && cd $d && git init -q -b main && echo "base $r" > a.txt && echo "$r sub" > sub/s.txt && echo ignored/ > .gitignore && git add -A && $G commit -qm base
  git worktree add -q -b side /mnt/c/qarekey/$r-wt
  for w in $r $r-wt; do cd /mnt/c/qarekey/$w; echo "changed $w" >> sub/s.txt; echo "new $w" > new.txt; echo "staged $w" > staged.txt; git add staged.txt; mkdir ignored; echo "only here $w" > ignored/keep.txt; done
done
cd /mnt/c/qarekey/u-inside && git worktree add -q -b inside /home/u/qarekey-inside && echo "work in the distro" > /home/u/qarekey-inside/only-here.txt
cat /mnt/c/qarekey/u-go/.git/worktrees/*/gitdir`))
  await start('start app'); await step('settings', q.basics); await js('await g().updateSettings({experimentalWslHosts:true});await zz(2000);return 1')
  for (const name of NAMES) log(`added ${name} ` + J(await js(`const r=await g().addRepoPath(A.p,'git');await zz(2000);if(!r)return null;await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(1500);return [r.path,(g().worktreesByRepo[r.id]||[]).map(w=>w.path)]`, { p: `${ROOT}\\${name}` })))
  if (NEVER) { // the C: project's file in front and no terminal tab anywhere, so the next start opens none
    const id = await open('u-go'); log('file in front, terminals closed ' + J(await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.id===A.id);await g().openFile({filePath:w.path+(w.path.includes('\\\\')?'\\\\':'/')+'a.txt',relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(3000);for(const t of Object.values(g().tabsByWorktree).flat())g().closeTab(t.id);await zz(4000);return {terminals:Object.values(g().tabsByWorktree).flat().map(t=>t.id),files:(g().openFiles||[]).map(f=>f.filePath)}`, { id }))); await sleep(8000)
  }
  await step('quit', () => q.quitApp()); log(killAll()); await sleep(3000)
  log(`saved paths changed to the \\\\wsl.localhost form: ${useSharePaths(files(), log)}`)
  await start('start with the \\\\wsl.localhost paths')
  for (const name of NAMES) { await js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.name));await g().fetchWorktrees(r.id).catch(()=>{});await zz(1500);return 1`, { name }); const state = await known(name); log(`now ${name} ${J(state)}`); if (!state || (name.startsWith('u-') ? !isShare(state.path) : !isDrive(state.path))) setup(name + ' has the wrong path') }
  if (NEVER) return
  for (const name of NAMES) await use(name)
  await saved(NAMES)
}

/** #84070: the conversion restarts Orca while an unsaved file is open in the main or in a second window */
export async function restart(where) {
  app(); NAMES = ['u-go']; if (where === 'second') DIRTY = ['']; OFF = { ...OFF, ...noParent() }; const title = `restart, unsaved file in the ${where} window`
  try {
    await prepare(); const before = { state: await known('u-go'), disk: disk('u-go'), git: status('u-go'), where: whereSaved(noJournal(), 'u-go') }
    if (where === 'second') { await open('u-go'); await toSecondWindow() } else log('unsaved texts by window ' + J(await drafts()))
    await sleep(5000); const told = await watchRestart({ title, ask: () => agree('u-go'), phase: () => journals()[0]?.phase ?? (journalFolder ? 'none' : null), mark: 'prepared', done: 'none' })
    if (told.answer.outcome !== 'restarting') setup('not accepted ' + J(told.answer))
    const now = await drafts(); log('unsaved texts by window afterwards ' + J(now)); const list = Array.isArray(now) ? now.flatMap(([, l]) => l ?? []) : []
    verdict(title, { ...told.checks, 'each unsaved text is there once, at C:\\': DIRTY.every((end) => list.filter(([path, text]) => text === `DRAFT-u-go${end}` && isDrive(path)).length === 1) })
    if (told.fresh && where === 'main') await converted('u-go converted by its own restart', 'u-go', before)
  } catch (error) { const line = `RESULT ${title}: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}

/** shell history files that hold the command typed before the conversion */
function shellHistories() {
  const list = [], walk = (d) => { let l; try { l = readdirSync(d, { withFileTypes: true }) } catch { return } for (const e of l) { const f = join(d, e.name); if (e.isDirectory()) walk(f); else if (/history/i.test(e.name)) try { const n = readFileSync(f, 'latin1').split('HIST-u-go').length - 1; if (n) list.push([f.slice(-90), n]) } catch (x) { list.push([f.slice(-90), x.code]) } } }
  for (const d of ['terminal-history', 'terminal-history-wsl']) walk(join(q.dataDir(TAG), 'orca-dev', d)); return list
}
async function arrowUp(title) {
  log(`SHELL HISTORY ${title} ${J(shellHistories(), 2500)}`); const id = await open('u-go')
  const tab = await js('const had=(g().tabsByWorktree[A.id]||[]).map(t=>t.id);g().createTab(A.id);await zz(1500);return (g().tabsByWorktree[A.id]||[]).map(t=>t.id).find(t=>!had.includes(t))', { id }); await sleep(12000)
  await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`)
  const w = await q.win(), ups = []; for (let i = 0; i < 6; i++) { await w.press('ArrowUp', 38); await sleep(1200); ups.push(String(await allLines()).split('\n').at(-1)) } w.close(); await q.shot(`arrow-up-${title.replace(/\W+/g, '-')}`); await js('g().closeTab(A.tab);return 1', { tab }).catch(() => ''); log(`${title}: arrow-up ${J(ups)}`)
  verdict(`${title}, shell history`, { 'arrow-up in a new terminal brings the old command': ups.some((x) => x.includes('HIST-u-go')) })
}
const chatTabs = () => js(`return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).filter(t=>t.contentType==='agent-session').map(t=>[t.id,t.customLabel||t.label])`)
async function chatThere(title, ask) {
  await open('u-go'); const tabs = await chatTabs(); log(`${title}: chat tabs ${J(tabs)}; click ${await q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&/turn-1/.test(e.innerText))`))}`); await sleep(7000)
  const history = await js(`return ['turn-1 edit-1','turn-1 edit-2'].map(t=>document.body.innerText.includes(t))`); await q.shot(`chat-${title.replace(/\W+/g, '-')}`); const checks = { 'one chat tab': tabs?.length === 1, 'its messages are shown': J(history) === '[true,true]' }
  if (ask) { const said = await q.say('turn-1 edit-4', 15000), mem = await js(`return (document.body.innerText.match(/I remember [^\\n]*/g)||[]).slice(-1)[0]??''`); log(`${title}: chat answer ${J([mem, said])}`); await q.shot(`chat-answer-${title.replace(/\W+/g, '-')}`); checks['it answers with its memory'] = /edit-1/.test(mem) && /edit-2/.test(mem) && /edit-4/.test(mem) }
  verdict(`${title}, chat`, checks)
}
/** #83364: the older drive conversion over the store code it now shares: terminal text and folder, shell history, chat, one more restart */
export async function shared() {
  app(); NAMES = ['u-go']
  try {
    log('build: ' + q.buildAgent()); const out = join(q.bin, 'claude-linux'), wp = (x) => `/mnt/${x[0].toLowerCase()}${x.slice(2).replaceAll('\\', '/')}`
    log('build for the distro: ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', '--target=bun-linux-x64', join(import.meta.dirname, 'stand-in-claude.cjs'), '--outfile', out], 240000).slice(-300))
    log('install: ' + q.wsl('-d', 'qarun', '-u', 'root', '--', 'bash', '-c', `mkdir -p /opt/qa-agent && cp '${wp(out)}' /opt/qa-agent/claude && chmod 755 /opt/qa-agent/claude && chown -R u /opt/qa-agent && ln -sf /opt/qa-agent/claude /usr/local/bin/claude; ls -l /usr/local/bin/claude`))
    await prepare(); await terminal('u-go'); await enter('echo HIST-u-go'); await enter('history -a')
    await sleep(8000); await saved(NAMES)
    log('SHELL HISTORY before ' + J(shellHistories(), 2500)); if (!shellHistories().length) log('NOTE the command is in no shell history file of Orca before the conversion')
    const before = { state: await known('u-go'), disk: disk('u-go'), git: status('u-go'), where: whereSaved(noJournal(), 'u-go') }; log('before ' + J(before.state, 2500))
    const answer = await agree('u-go'); log('answer ' + J(answer)); if (answer.outcome !== 'restarting') setup('not accepted ' + J(answer))
    await sleep(10000); await q.openAfterQuit(10); await finished(); log(killAll()); await sleep(4000); await start('start after the conversion'); await finished()
    for (const title of ['converted', 'after one more restart']) { await converted(title, 'u-go', before); await arrowUp(title); if (title === 'converted') { await sleep(4000); await q.killApp(); log(killAll()); await sleep(4000); await start('one more restart') } }
  } catch (error) { const line = `RESULT shared: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}

/** #92290: no terminal was opened since Orca started; an empty terminal list must not stop the conversion */
export async function never() {
  app(); NAMES = ['u-go']; NEVER = true
  try {
    await prepare(); const state = await known('u-go'), was = { disk: disk('u-go'), git: status('u-go') }, tabs = await js('return Object.values(g().tabsByWorktree).flat().map(t=>[t.id,t.ptyId??null])'), screens = await js("return document.querySelectorAll('.xterm').length")
    log(`before ${J(state)}; terminal tabs ${J(tabs)}, terminals on screen ${screens}`); log('ORCA PROCESSES ' + q.ps(`(Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'ud-${TAG}|home-${TAG}' -and $_.CommandLine -notmatch '--type=' } | % { $_.Name + ' ' + $_.ProcessId + ' parent ' + $_.ParentProcessId }) -join ', '`)); if (tabs.some(([, pty]) => pty) || screens) setup('a terminal is open already')
    const t0 = Date.now(), answer = await agree('u-go'), ms = Date.now() - t0; log(`answer after ${ms} ms ${J(answer)}`); await q.shot('never-answer')
    verdict('no terminal opened since the start: the conversion is accepted', { restarting: answer.outcome === 'restarting', 'names no terminal': !/terminal|unverifiable|process-running/i.test(J(answer)) })
    if (answer.outcome === 'restarting') {
      await sleep(10000); await q.openAfterQuit(10); await finished(); log(killAll()); await sleep(4000); await start('start after the conversion'); await finished()
      const now = await known('u-go'), delta = changes(was.disk, disk('u-go')), git = status('u-go'), where = whereSaved(noJournal(), 'u-go'); log(`after ${J(now)}; folders ${J(delta)}; saved ${J(where)}`)
      await terminal('u-go'); await enter('pwd'); const text = String(await screen()); await q.shot('never-converted'); log('terminal ' + J(text.slice(-400)))
      verdict('no terminal opened since the start: converted', { 'journal done': !journals().length, 'project at C:\\': !!now && isDrive(now.path), 'both workspaces at C:\\': now?.worktrees.length === state.worktrees.length && now.worktrees.every(([path]) => isDrive(path)), 'no old path in the profile': !where.old.length, 'no file gone or added': !delta.gone.length && !delta.added.length, 'Git for Windows shows the same work': J(git.windows) === J(was.git.wsl), 'a new terminal works': text.includes('/mnt/c/qarekey/u-go') })
    }
  } catch (error) { const line = `RESULT never: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw').catch(() => '') }
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}

export async function run() {
  app(); const before = {}
  const look = async (name) => ({ state: await known(name), disk: disk(name), git: status(name), where: whereSaved(noJournal(), name) })
  const part = async (title, work) => { log(`\n##### ${title}`); try { await work() } catch (error) { const line = `RESULT ${title}: ${/^SETUP/.test(error.message) ? error.message : 'THREW ' + error.stack}`; log(line); verdicts.push(line); await q.shot('threw-' + title.replace(/\W+/g, '-')).catch(() => '') } }
  try { await prepare(); for (const name of NAMES) before[name] = await look(name); log('before u-go: ' + J(before['u-go'].git, 2500)) } catch (error) { log('RESULT prepare: ' + (error.stack ?? error)); await q.shot('threw-prepare').catch(() => ''); await q.killApp().catch(() => ''); process.exit(0) }

  await part('refused, a program runs in a terminal', async () => {
    await terminal('u-busy'); await enter('sleep 54321'); const runs = () => bash("pgrep -c -f '^sleep 54321$'")
    if (runs() !== '1') setup('the program does not run')
    const answer = await agree('u-busy'); log('answer ' + J(answer))
    verdict('u-busy refused', { 'terminals-blocked': answer.outcome === 'terminals-blocked', 'names the program': /process-running/.test(J(answer)), 'nothing planned': journals().length === 0, 'the program still runs': runs() === '1' })
    await untouched('u-busy unchanged', 'u-busy', before['u-busy'])
  })
  await part('refused, a worktree lies inside the distro', async () => {
    const inside = () => bash('cd /home/u/qarekey-inside && git status --porcelain -b && cat a.txt only-here.txt | sha256sum'), was = inside()
    const answer = await agree('u-inside'); log('answer ' + J(answer))
    verdict('u-inside refused', { refused: answer.outcome === 'refused', 'names the worktree': /wsl-authored-worktrees/.test(J(answer)) && /qarekey-inside/.test(J(answer)), 'nothing planned': journals().length === 0, 'work in the distro unchanged': inside() === was && /only-here/.test(was) })
    await untouched('u-inside unchanged', 'u-inside', before['u-inside'])
  })
  let plan = null
  await part('normal', async () => {
    const answer = await agree('u-go'); log('answer ' + J(answer)); plan = journals()[0]?.text ?? null
    verdict('u-go accepted', { 'asked about the worktree': answer.asked, restarting: answer.outcome === 'restarting' })
    if (answer.outcome !== 'restarting') return
    await sleep(10000); await q.openAfterQuit(10); await finished(); log(killAll()); await sleep(4000); await start('start after the conversion'); await finished()
    await converted('u-go converted', 'u-go', before['u-go'])
    for (const name of LEFT) await untouched(`${name} after u-go`, name, before[name])
  })
  await part('Orca dies before the restart converts anything', async () => {
    const answer = await agree('u-kill'); await q.killApp(); log(killAll()); await sleep(3000); log(`answer ${J(answer)}, journal ${J(phases())}`)
    if (journals()[0]?.phase !== 'prepared') setup('Orca was not killed in time, journal ' + J(phases()))
    const where = whereSaved(noJournal(), 'u-kill'), delta = changes(before['u-kill'].disk, disk('u-kill'))
    log(`u-kill, dead: saved with C:\\ before ${J(before['u-kill'].where.new, 2500)}; now ${J(where.new, 2500)}; old path now ${J(where.old, 1500)}`)
    verdict('u-kill, dead', { 'saved state still names the old path': where.old.length > 0 && J(where.new.map(noCount)) === J(before['u-kill'].where.new.map(noCount)), 'folders unchanged': delta.gone.length + delta.added.length + delta.changed.length === 0 })
    await start('start after the crash'); await finished(); await converted('u-kill converted at the next start', 'u-kill', before['u-kill'])
  })
  await part('Orca dies while the next start converts', async () => {
    const answer = await agree('u-torn'); await q.killApp(); log(killAll()); await sleep(3000); log('answer ' + J(answer))
    if (journals()[0]?.phase !== 'prepared') setup('Orca was not killed in time, journal ' + J(phases()))
    q.hold('qarun'); const starting = q.startApp(TAG, OFF).catch(String); let at = null
    for (const t = Date.now(); Date.now() - t < 100000; await sleep(5)) { const journal = journals()[0]; if (!journal || journal.phase === 'profile-rewritten') { at = phases()[0] ?? 'already finished'; break } }
    await q.killApp(); log(killAll()); await starting; await sleep(3000); log(`killed when the journal said: ${at}; now ${J(phases())}`)
    if (!journals().length) log('NOTE the conversion was over before the kill; this case then only repeats the one before')
    await start('start after the second crash'); await finished(); await converted('u-torn converted after two crashes', 'u-torn', before['u-torn'])
  })
  // the same moment, without depending on the timing: u-go is converted, but its journal says nothing is done yet
  await part('the journal of a finished conversion comes back', async () => {
    if (!plan || !journalFolder) setup('no journal kept')
    const was = J(await known('u-go'), 9000); await q.killApp(); log(killAll()); await sleep(3000)
    const record = JSON.parse(plan); writeFileSync(join(journalFolder, record.migrationId + '.json'), JSON.stringify(record))
    await start('start with the old journal'); const done = await finished(), now = J(await known('u-go'), 9000)
    verdict('u-go converted twice', { 'journal done': done, 'same in Orca': now === was }); if (now !== was) log(`was ${was}\nis ${now}`)
    await converted('u-go after the second conversion', 'u-go', before['u-go'])
  })
  await part('at the end', async () => { for (const name of [...LEFT, 'u-inside']) await untouched(`${name} at the end`, name, before[name]) })
  log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); log(killAll()); process.exit(0)
}
