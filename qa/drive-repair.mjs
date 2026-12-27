// #85074: Repair and the move for a C:\ project whose worktrees WSL Git linked, with an unsaved text open in the worktree. Distros of its own: qamove1a mounts drives at /mnt, qamove1b at /win and has a real folder of its own at /mnt/c/qarep
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { savedTexts } from './saved-paths.mjs'
import { audit, probe, restart as relaunched } from './relaunch.mjs'
const { log, js, sleep, step } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, tag = 'rep', ROOT = 'C:\\qarep', A = 'qamove1a', B = 'qamove1b'
export const J = (x, n = 1500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n)
export const inside = (d, s, user = 'u') => { const r = spawnSync('wsl.exe', ['-d', d, '-u', user, '--cd', '/', '--exec', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 120000, windowsHide: true, env: { ...process.env, WSL_UTF8: '1' } }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
export const git = (cwd, ...a) => q.sh('git', ['-c', 'safe.directory=*', '-C', cwd, ...a]).trim()
export const up = (d) => q.running().split(',').includes(d)
const read = (f) => { try { return readFileSync(f, 'utf8').trim() } catch (e) { return e.code } }
/** every file below .git except indexes and logs, which looking can rewrite */
const hash = (repo) => { const h = createHash('sha256'), walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : 1)) { const f = join(d, e.name); if (e.isDirectory()) walk(f); else if (!/^(index|FETCH_HEAD|.*\.lock)$/.test(e.name)) h.update(relative(repo, f)).update(readFileSync(f)) } }; walk(join(repo, '.git')); return h.digest('hex').slice(0, 16) }
export const links = (n) => ({ record: read(`${ROOT}\\${n}\\.git\\worktrees\\${n}-wt\\gitdir`), worktree: read(`${ROOT}\\${n}-wt\\.git`), git: hash(`${ROOT}\\${n}`) })
export const verdicts = []
export const verdict = (name, checks) => { const bad = Object.entries(checks).filter(([, ok]) => ok !== true).map(([k]) => k), l = `VERDICT ${bad.length ? 'FAIL' : 'PASS'} ${name}${bad.length ? ': NOT ' + bad.join('; NOT ') : ''} (${Object.keys(checks).length} checks: ${Object.keys(checks).join('; ')})`; log(l); verdicts.push(l) }
export const lists = (d, n, mnt) => ({ windowsList: git(`${ROOT}\\${n}`, 'worktree', 'list', '--porcelain').replace(/\s*\n\s*/g, ' ; '), windowsStatus: git(`${ROOT}\\${n}-wt`, 'status', '-sb'), distroList: inside(d, `git -C ${mnt}/c/qarep/${n} worktree list --porcelain`).replace(/\s*\n\s*/g, ' ; '), distroStatus: inside(d, `git -C ${mnt}/c/qarep/${n}-wt status -sb 2>&1`) })

export function importDistro(d, root) {
  const t = join(q.tmp, 'wsl'); if (q.wsl('--list', '--quiet').split(/\s+/).includes(d)) throw new Error('SETUP: exists ' + d)
  log(`import ${d}: ` + q.sh('wsl.exe', ['--import', d, join(t, d), join(t, 'u.wsl'), '--version', '2'], 400000).trim())
  log(q.sh('wsl.exe', ['-d', d, '-u', 'root', '--', 'bash', q.wp(join(q.here, 'guest-setup.sh')), q.wp(join(t, 'node.tar.xz'))], 400000).trim())
  if (root) { log(inside(d, `printf '[automount]\\nroot=${root}\\n' >> /etc/wsl.conf; mkdir -p /mnt/c/qarep; chown -R u /mnt/c`, 'root')); q.wsl('--terminate', d) }
  log(`${d} mounts: ` + inside(d, `grep -E 'drvfs|9p' /proc/mounts | cut -c1-150; cat /etc/wsl.conf; git config --global user.name qa; git config --global user.email qa@example.invalid; git --version`)) }
export function project(d, n, mnt) {
  log(`${n}: ` + inside(d, `set -e; r=${mnt}/c/qarep/${n}; mkdir -p $r; cd $r; git init -q -b main; echo 'base ${n}' > a.txt; git add -A; git commit -qm base; git worktree add -b ${n}-side /mnt/c/qarep/${n}-wt 2>&1; cat .git/worktrees/*/gitdir /mnt/c/qarep/${n}-wt/.git`)); log(`${n} links ${J(links(n))}`) }

/** what the store has for a project, whether or not its worktree is still listed */
export const known = (n) => js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.n));if(!r)return null;const p=(g().projects||[]).find(p=>p.sourceRepoIds?.includes(r.id));return {repo:r.id,project:p?.id,runtime:p?.localWindowsRuntimePreference??null,worktrees:(g().worktreesByRepo[r.id]||[]).map(w=>[w.path,w.id]),files:(g().openFiles||[]).filter(f=>f.worktreeId.startsWith(r.id)).map(f=>[f.filePath,f.isDirty,g().editorDrafts?.[f.id]??null,f.worktreeId]),waiting:Object.entries(g().strandedEditorDrafts||{}).map(([k,v])=>[k,v.map(d=>d.dirtyDraftContent)])}`, { n })
export const draftOf = async (n) => { const k = await known(n); return JSON.stringify([k?.files, k?.waiting]).includes(`UNSAVED-${n}`) }
export const onDisk = (n) => savedTexts(q.stateFiles(tag).filter((f) => /\.(json|db|sqlite)$/.test(f)), 'qarep').filter(([, t]) => String(t).includes(`UNSAVED-${n}`)).map(([p]) => p)
/** brings the worktree to the front the way a click on its row does, and reads the editor */
export async function shownText(n) { const k = await known(n), on = (f) => k.worktrees.find(([, id]) => id === f[3]), f = k?.files?.find((f) => String(f[2]).includes(`UNSAVED-${n}`) && on(f)); if (!f) { log(`${n}: no listed worktree has a tab with the text ${J(k, 2500)}`); return 'NOT LISTED' }; const said = await js(`g().setActiveView('terminal');g().setActiveWorktree(A.id);await zz(5000);const f=g().openFiles.find(f=>f.worktreeId===A.id&&f.filePath===A.f);if(f&&g().setActiveFile)g().setActiveFile(f.id);await zz(2500);const ed=[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText.replace(/\\u00a0/g,' ')).join('|');return ed.includes('UNSAVED-')?'editor: '+ed:'page: '+(document.body.innerText.match(/Unable to load file[\\s\\S]{0,500}|Unsaved Changes[\\s\\S]{0,300}/)||[''])[0]`, { id: f[3], f: f[0] }); await q.shot(`text-${n}-${Date.now() % 100000}`); return `${said} (tab ${f[0]})` }
const noTerminals = (n) => js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.n));let c=0;for(const w of g().worktreesByRepo[r.id]||[])for(const t of [...(g().tabsByWorktree[w.id]||[])]){g().closeTab(t.id);c++}await zz(2500);return c`, { n })
export async function add(d, n) {
  log(`add ${n} ` + J(await js(`const r=await g().addRepoPath(A.p,'git');if(!r)return null;await zz(1500);const p=(g().projects||[]).find(p=>p.sourceRepoIds?.includes(r.id));await g().updateProject(p.id,{localWindowsRuntimePreference:{kind:'wsl',distro:A.d}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(3000);return [r.id,p.id]`, { p: `${ROOT}\\${n}`, d }))); const k = await known(n); log(`${n} on WSL Git: ${J(k)}`)
  const w = k?.worktrees.find(([p]) => p.replaceAll('\\', '/').endsWith(`${n}-wt`)); if (!w) throw new Error(`SETUP: worktree of ${n} not listed`)
  const f = w[0] + (w[0].includes('\\') ? '\\' : '/') + 'a.txt'; log(J(await js(`g().setActiveView('terminal');g().setActiveWorktree(A.id);await zz(5000);await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(4000);return g().openFiles.map(f=>f.filePath)`, { id: w[1], f })))
  log('typed ' + await q.click(q.rect(`[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`)) + ' ' + await q.type(`DRAFT-UNSAVED-${n} `)); await sleep(1500); log(`terminals closed ${J(await noTerminals(n))}`); await q.shot(`edited-${n}`); if (!await draftOf(n)) throw new Error(`SETUP: no unsaved text in ${n}: ${J(await known(n))}`) }
export const toWindowsGit = async (n, d) => { log(`${n} to Git for Windows: ` + J(await js(`const r=g().repos.find(r=>r.path.replace(/\\\\/g,'/').endsWith('/'+A.n));const p=g().projects.find(p=>p.sourceRepoIds?.includes(r.id));await g().updateProject(p.id,{localWindowsRuntimePreference:{kind:'wsl',distro:A.d,git:'windows-host'}});await zz(2000);await g().fetchWorktrees(r.id).catch(()=>{});await zz(4000);return 1`, { n, d }))); log(`${n} on Git for Windows: ${J(await known(n))}`) }

export const settings = async (n) => { const k = await known(n); await js(`g().openSettingsTarget({pane:'repo',repoId:A.id,hostId:'local',sectionId:'hosts'});g().openSettingsPage();await zz(6000);return 1`, { id: k.repo }); return says() }
/** the rows about Git and worktrees, with their buttons */
export const says = () => js(`const e=[...document.querySelectorAll('p,li,[role=alert]')].filter(e=>e.offsetParent&&/WSL|Git|qamove|Repair|qarep/.test(e.innerText)).map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,420));return {texts:[...new Set(e)].slice(0,14),buttons:[...document.querySelectorAll('button')].filter(b=>b.offsetParent&&/Repair|Git for Windows|Check|Move|Start/.test(b.innerText)).map(b=>b.innerText.trim()+(b.disabled?' (off)':'')),dialogs:[...document.querySelectorAll('[role=dialog]')].map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,1800))}`)
export const button = (re) => q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&${re}.test(b.innerText.trim())&&!b.disabled)`))
/** one real click, then every toast and the running distros for `ms` */
export async function press(re, name, ms = 30000, watch = null) { const c = await button(re), toasts = new Set(), seen = new Set(), t0 = Date.now(); let shot = false; while (Date.now() - t0 < ms) { for (const x of await js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | '))`).catch(() => [])) toasts.add(x); if (toasts.size && !shot) { shot = true; await q.shot(`${name}-toast`) } if (watch && up(watch)) seen.add(watch); await sleep(500) } await q.shot(`${name}-after`); const r = { click: c, toasts: [...toasts], started: [...seen], page: await says() }; log(`${name}: ${J(r, 4000)}`); return r }
export const stop = async (d) => { for (let i = 0; i < 4; i++) { log(await q.stopDistro(d)); await sleep(3000); if (!up(d)) return } throw new Error(`SETUP: ${d} does not stay stopped`) }
const mine = () => q.ps(`Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | ? { $_.CommandLine -match 'ud-${tag}' } | % { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`)
export async function boot(title) { const s = await step(title, () => q.startApp(tag, OFF)); if (/NO PAGE/.test(String(s))) throw new Error('SETUP: ' + title); await sleep(10000) }
export async function restart(title, names) { await q.leaveSettings().catch(() => ''); await sleep(8000); for (const n of names) log(`saved text ${n}: ${J(onDisk(n))}`); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); mine(); await sleep(3000); await boot(title); for (const n of names) log(`after restart ${n}: ${J(await known(n), 2500)}`) }
export const watchStopped = async (d, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (up(d)) return `STARTED after ${Date.now() - t0} ms`; await sleep(700) } return 'stayed stopped' }

/** the old copy on the drive that names the very same record: Repair must ask the distro, not trust it */
const copyOnDrive = (n) => { mkdirSync(`${ROOT}\\${n}-wt`, { recursive: true }); writeFileSync(`${ROOT}\\${n}-wt\\.git`, `gitdir: /mnt/c/qarep/${n}/.git/worktrees/${n}-wt\n`); writeFileSync(`${ROOT}\\${n}-wt\\a.txt`, 'WINDOWS COPY\n') }
const cases = {
  // the files of case 3 with the distro stopped
  async stoppedOwn() { q.hold(B); await sleep(3000); const own = () => inside(B, 'cat /mnt/c/qarep/five-wt/.git /mnt/c/qarep/five-wt/a.txt'), o0 = own(); await settings('five'); await stop(B); await stoppedCase('five', "1c stopped distro that has its own folder there", false, B); q.hold(B); await sleep(3000); verdict("1c the distro's own folder", { unchanged: o0 === own() }) },
  // the record is from the time the distro mounted drives at /mnt; now it mounts them at /win and has nothing there
  async former() { await runningCase('four', '2c running distro, record from an earlier /mnt mount', false, B, '/win') },
  // the project already runs Git for Windows
  async stoppedW2() { await settings('six'); await stop(A); await stoppedCase('six', '1 again: stopped distro, project on Git for Windows', false) },
  async moveFive() { await cases.move('five') },
  async stoppedW() { await settings('one'); await stop(A); await stoppedCase('one', '1 stopped distro, project on Git for Windows', false) },
  async runningW() { await runningCase('one', '2 running distro, /mnt/c record, project on Git for Windows', false) },
  // the project is on WSL Git and the user chose "Use Git for Windows"
  async stoppedG() { await settings('two'); await stop(A); log('review ' + J(await press('/^Use Git for Windows$/', 'two-review', 12000, A), 3000)); await stoppedCase('two', '1b stopped distro, switching from WSL Git', true) },
  async runningG() { await runningCase('two', '2b running distro, switching from WSL Git', true) },
  async own() {
    q.hold(B); await sleep(3000); const own = () => inside(B, `cat /mnt/c/qarep/three-wt/.git /mnt/c/qarep/three-wt/a.txt; ls -A /mnt/c/qarep/three-wt`), l0 = links('three'), o0 = own(); log(`three before ${J(l0)} own ${J(o0)}`); log('settings ' + J(await settings('three'), 3000)); await q.shot('three-offered')
    const r = await press('/^Repair$/', 'three-repair', 20000), l1 = links('three'), o1 = own(), said = r.toasts.join(' ') + ' ' + r.page.texts.join(' '), kept = await draftOf('three'); log(`three after ${J(l1)}; ${J(lists(B, 'three', '/win'), 3000)}`)
    await restart('start after case 3', ['three']); const text = await shownText('three'), l2 = links('three'); log(`three text after restart ${J(text)}; ${J(l2)}`)
    verdict('3 the distro has its own folder there', { 'Repair clicked': !/NOT FOUND/.test(r.click), 'record and .git unchanged': J(l0) === J(l1) && J(l0) === J(l2), "distro's folder unchanged": o0 === o1, 'says inside WSL': /inside (WSL|qamove1b)/.test(said), 'unsaved text kept': kept, 'unsaved text shown after restart': /UNSAVED-three/.test(text) }) },
  async move(n = 'three') {
    q.hold(B); await sleep(3000); const before = inside(B, `cd /mnt/c/qarep/${n}-wt; cat .git; git status -sb; git rev-parse HEAD; find . -type f | sort | xargs sha256sum`), l0 = links(n); log('before the move ' + J(before, 2500)); log('settings ' + J(await settings(n), 3000)); await q.shot('move-offer')
    // after a restart the page only guesses again, so Repair says first that it is inside WSL
    if (/Repair/.test(J((await says()).buttons))) await press('/^Repair$/', 'move-repair', 12000)
    const c = await press('/^Check if they can move$/', 'move-check', 15000), o = await press('/^Move to Windows/', 'move-dialog', 6000); if (!o.page.dialogs.length) { log('RESULT move: no dialog, ' + J(c, 3000)); return verdict('move', { 'the move is offered': false }) }
    const journal = () => q.stateFiles(tag).filter((f) => /distro-worktree-moves$/.test(dirname(f)) && /\.json$/.test(f)).map((f) => { try { return JSON.parse(readFileSync(f, 'utf8')) } catch (e) { return { phase: String(e) } } }).filter((x) => /Error/.test(x.phase) || J(x, 9000).includes(`${n}-wt`)); let target = null; const seen = [], watch = setInterval(() => { for (const x of journal()) { target ??= x.worktrees?.[0]?.targetPath; if (seen.at(-1) !== x.phase) { seen.push(x.phase); log(`journal ${x.phase}`) } } }, 700)
    const back = await relaunched('the restart of the move', () => button('/^Move and restart$/')); clearInterval(watch); const done = journal(); log(`came back by itself ${back}; phases ${J(seen)}; journal now ${J(done, 4000)}`); await q.shot('move-restarted').catch((e) => log('no page after the move: ' + e.message)); const alone = await known(n).catch(String); log('the app that came back ' + J(alone, 3000)); if (!back) { mine(); await sleep(4000); q.hold(B); await boot('start after the move') }
    const k = await known(n), text = await shownText(n), l1 = git(`${ROOT}\\${n}`, 'worktree', 'list', '--porcelain'); log(`after the move ${J(k, 3000)}; target ${target}; text ${J(text)}; list ${J(l1)}; status ${target && git(target, 'status', '-sb')}; HEAD ${target && git(target, 'rev-parse', 'HEAD')}; a.txt ${target && read(join(target, 'a.txt'))}`)
    const old = inside(B, `cd /mnt/c/qarep/${n}-wt; cat .git; find . -type f ! -name .git | sort | xargs sha256sum`), sums = (s) => s.split('\n').filter((l) => /^[0-9a-f]{64} /.test(l) && !/\.\/\.git$/.test(l)).join(); log(`old folder ${J(old, 2000)}; distro list ${J(inside(B, `git -C /win/c/qarep/${n} worktree list --porcelain`))}; notices ${J(await settings(n), 2500)}`); await q.shot('move-settings')
    verdict('move out of the distro', { 'came back by itself': back, 'finished by the app that came back': seen.length > 0 && (done.length ? done.every((x) => x.phase === 'finished') : true), 'new folder on the drive, on the branch': !!target && new RegExp(`${n}-side`).test(git(target, 'status', '-sb')), 'Windows list names it': !!target && l1.toLowerCase().includes(target.replaceAll('\\', '/').toLowerCase()), 'old files kept': sums(before) === sums(old) && sums(old).length > 60, 'workspace listed in the new folder': !!k?.worktrees.some(([p]) => p.replaceAll('/', '\\').toLowerCase() === target?.replaceAll('/', '\\').toLowerCase()), 'unsaved text shown': new RegExp(`UNSAVED-${n}`).test(text), 'Windows copy untouched': l0.worktree === read(`${ROOT}\\${n}-wt\\.git`) }) }
}
async function stoppedCase(n, name, switching, A = 'qamove1a') {
  const l0 = links(n), p0 = await says(); log(`${n} before, distro stopped ${!up(A)}: ${J(l0)} ${J(p0, 3000)}`); await q.shot(`${n}-stopped-offered`); const r = await press('/^Repair$/', `${n}-stopped`, 45000, A), l1 = links(n), kept = await draftOf(n), still = /Repair/.test(J(r.page.buttons)); log(`${n} after ${J(l1)}`)
  await restart('start with the distro stopped', [n]); const idle = await watchStopped(A, 60000), draft = await draftOf(n), l2 = links(n); log(`${n} 60 s after the restart, nothing clicked: ${idle}`)
  const text = await shownText(n); log(`${n} text ${J(text)}; distro runs now ${up(A)}`)
  verdict(name, { 'Repair clicked': !/NOT FOUND/.test(r.click), 'no record changed': J(l0) === J(l1) && J(l0) === J(l2), 'distro not started by Repair': !r.started.length, 'says it is stopped and to start it': r.toasts.join().includes(`${A} is stopped`) && /Start it, then choose Repair again\./.test(r.toasts.join()), 'button stays': still, 'unsaved text kept': kept && draft, 'distro not started by the restart': idle === 'stayed stopped', 'unsaved text shown after restart': text.includes(`UNSAVED-${n}`) }) }
async function runningCase(n, name, switching, A = 'qamove1a', mnt = '/mnt') {
  q.hold(A); await sleep(3000); const l0 = links(n), f0 = read(`${ROOT}\\${n}-wt\\a.txt`); log(`${n} before ${J(l0)}; ${J(lists(A, n, mnt), 3000)}`); log('settings ' + J(await settings(n), 3000)); if (switching) await press('/^Use Git for Windows$/', `${n}-review`, 8000)
  const r = await press('/^Repair$/', `${n}-running`, 20000), l1 = links(n), kept = await draftOf(n); let sw = null; if (switching) { sw = await press('/^Use Git for Windows$/', `${n}-switch`, 8000); log(`${n} project ${J((await known(n))?.runtime)}`) } const s = lists(A, n, mnt); log(`${n} after ${J(l1)}; ${J(s, 3000)}; ${J(await known(n), 2500)}`)
  await restart('start after the repair', [n]); const text = await shownText(n), k = await known(n); log(`${n} text ${J(text)}; settings ${J(await settings(n), 2500)}`); await q.leaveSettings()
  verdict(name, { 'Repair clicked': !/NOT FOUND/.test(r.click), 'says done': /Worktree links repaired/.test(r.toasts.join()), 'record names the drive path': l1.record === `C:/qarep/${n}-wt/.git`, 'Windows list right': s.windowsList.includes(`worktree C:/qarep/${n}-wt ;`) && !/prunable/.test(s.windowsList), 'Windows Git works in the worktree': s.windowsStatus.startsWith(`## ${n}-side`), [switching ? "distro's Git can't use it, as the page says" : "distro's Git still works in it, as the page says"]: s.distroStatus.startsWith(`## ${n}-side`) !== switching, 'file on disk untouched': f0 === read(`${ROOT}\\${n}-wt\\a.txt`), 'unsaved text kept': kept, 'still listed': !!k?.worktrees.some(([p]) => /-wt$/.test(p)), 'unsaved text shown after restart': text.includes(`UNSAVED-${n}`) }) }

export async function run(...names) {
  app(); try {
    mkdirSync(ROOT, { recursive: true }); log('Windows ' + q.sh('git', ['--version'])); importDistro(A); importDistro(B, '/win/'); project(A, 'one', '/mnt'); project(A, 'two', '/mnt'); project(B, 'three', '/win')
    // an old copy on the drive that names the very same record: Repair must ask the distro, not trust it
    mkdirSync(`${ROOT}\\three-wt`, { recursive: true }); writeFileSync(`${ROOT}\\three-wt\\.git`, 'gitdir: /mnt/c/qarep/three/.git/worktrees/three-wt\n'); writeFileSync(`${ROOT}\\three-wt\\a.txt`, 'WINDOWS COPY\n'); log(`three with a copy ${J(links('three'))}`)
    q.hold(A); q.hold(B); await boot('start app'); await step('settings', q.basics); log(J(await js(`await g().updateSettings({experimentalWslHosts:true,editorAutoSave:false,worktreeVisibilityDefaults:{external:'show'}});await zz(2500);return [g().settings.experimentalWslHosts]`)))
    for (const [d, n] of [[A, 'one'], [A, 'two'], [B, 'three']]) await add(d, n); await toWindowsGit('one', A); await toWindowsGit('three', B); await sleep(4000); for (const n of ['one', 'two', 'three']) log(`text in ${n} after setup ${await draftOf(n)}`)
  } catch (e) { log('SETUP THREW ' + e.stack); await q.shot('setup-threw').catch(() => ''); process.exit(0) }
  await only(...names) }
/** two more projects for a second round in the same job */
export async function more(...names) {
  app(); try {
    q.hold(A); q.hold(B); await sleep(3000); Object.assign(OFF, probe()); audit(); project(A, 'six', '/mnt'); project(A, 'four', '/mnt'); project(B, 'five', '/win'); copyOnDrive('five'); await boot('start app'); log(J(await js(`await g().updateSettings({experimentalWslHosts:true,editorAutoSave:false,worktreeVisibilityDefaults:{external:'show'}});await zz(2500);return 1`)))
    await add(A, 'six'); await add(A, 'four'); await add(B, 'five'); await toWindowsGit('six', A); await toWindowsGit('four', B); await toWindowsGit('five', B)
  } catch (e) { log('SETUP THREW ' + e.stack); await q.shot('setup-threw').catch(() => ''); process.exit(0) }
  await only(...names) }
/** a main build: when does a second recovered copy appear, and what does a C:\ worktree of a stopped distro show */
export async function onMain() {
  app(); const KEY = 'orca:kept-worktree-text-copies', dontSave = '/^Don.t Save$/', copies = (k) => (k?.files ?? []).filter(([p]) => /recovered from/.test(p)).length
  const look = async (t) => { const k = await known('three'), key = await js(`return localStorage.getItem('${KEY}')`); log(`COPIES ${t}: ${copies(k)}; tabs ${J((k?.files ?? []).map(([p, , , w]) => [p, w]), 2500)}; key ${J(key, 2500)}`); return { n: copies(k), key } }
  try {
    mkdirSync(ROOT, { recursive: true }); importDistro(A); importDistro(B, '/win/'); project(A, 'one', '/mnt'); project(B, 'three', '/win'); copyOnDrive('three'); q.hold(A); q.hold(B); await boot('start app'); await step('settings', q.basics)
    await js(`await g().updateSettings({experimentalWslHosts:true,editorAutoSave:false,worktreeVisibilityDefaults:{external:'show'}});await zz(2500);return 1`); await add(A, 'one'); await add(B, 'three'); await toWindowsGit('three', B)
    const c = [await look('after the switch')]; await sleep(12000); c.push(await look('12 s later'))
    let ended = false, clicks = 0; await q.leaveSettings().catch(() => ''); const quit = q.quitApp().then((r) => { ended = true; return r }); await sleep(2500); while (!ended && clicks < 8) { const r = await Promise.race([button(dontSave).catch((e) => 'NOT FOUND ' + e.message), sleep(6000).then(() => 'NOT FOUND in time')]); if (!/NOT FOUND/.test(String(r))) { clicks++; log("Don't Save " + r) } await sleep(1500) }
    const how = await quit; log(`clean quit: ${how}; Don't Save clicked ${clicks} times`); await q.killApp().catch(() => ''); mine(); await sleep(3000); await boot('start after the clean quit'); c.push(await look('after the clean quit'))
    for (const i of [1, 2, 3]) { await sleep(12000); await q.killApp().catch(() => ''); mine(); await sleep(3000); await boot(`start after kill ${i}`); c.push(await look(`after kill ${i}`)) }
    log('RESULT copies ' + J(c.map((x) => x.n)) + `, quit was ${how}`)
  } catch (e) { log('COPIES THREW ' + e.stack); await q.shot('copies-threw').catch(() => '') }
  try {
    log('one ' + J(await known('one'))); if (!await draftOf('one')) log("one's text is gone after Don't Save, only the file is judged"); await stop(A); await restart('start with the distro stopped', ['one']); const said = async () => js(`const w=(g().worktreesByRepo[A.r]||[]).find(w=>w.path.endsWith('one-wt'));if(!w)return 'worktree not listed';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(3000);const f=w.path.replace(/\\/$/,'')+'/a.txt';await g().openFile({filePath:f,relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(5000);const t=document.body.innerText;return {denied:/Access denied/.test(t),said:(t.match(/Unable to load file[\\s\\S]{0,260}/)||[''])[0],editor:[...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText).join('|')}`, { r: (await known('one')).repo })
    log('DENIED? distro stopped: ' + J(await said()) + `; distro runs ${up(A)}`); await q.shot('denied-stopped'); q.hold(A); await sleep(5000); log('Retry ' + await button('/^Retry$/')); await sleep(6000); log('DENIED? distro started by the test, after Retry: ' + J(await said())); await q.shot('denied-running')
  } catch (e) { log('DENIED THREW ' + e.stack); await q.shot('denied-threw').catch(() => '') }
  log('ALL'); await q.killApp().catch(() => ''); process.exit(0) }
export async function only(...names) { for (const n of names) try { log(`##### ${n}`); await cases[n]() } catch (e) { log(`VERDICT NO RESULT ${n}: ${e.stack}`); await q.shot(`threw-${n}`).catch(() => '') } log('ALL\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); process.exit(0) }
