// A profile made by the released v1.4.323 (build322.mjs with OLD_SHA d0ea8932, in D:\a\v322) with bridge projects that never moved. `make` leaves it closed and copies it, `back` puts the copy back, `use` picks the build
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { endNormally } from './history.mjs'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { edit, stored } from './missing-workspace-texts.mjs'
import { keys, terminal } from './bridge-drop.mjs'
import { asPrerelease } from './released.mjs'
const { step, log, js, sleep } = q, off = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 3000) => JSON.stringify(x)?.slice(0, n)
export const OLD = 'D:\\a\\v322', NEW = q.root
export const use = (r) => { if (globalThis.PACKED) return globalThis.PACKED(r === OLD); q.setRoot(r); log(`== build ${q.sh('git', ['-C', r, 'rev-parse', 'HEAD'])} version ${JSON.parse(readFileSync(join(r, 'package.json'), 'utf8')).version}`) }
const git = (cwd, ...a) => { const r = spawnSync('git', ['-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', '-C', cwd, ...a], { encoding: 'utf8', windowsHide: true }); if (r.status) log(`git ${a.join(' ')}: ${r.stderr}`) }
export const places = (w) => ({ distro: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, worktree: `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\side`, drive: `C:\\qaupd\\${w}\\drive`, plain: `C:\\qaupd\\${w}\\plain` })
const FOLDERS = ['home', 'ud'], at = (tag, d, copy) => join(q.tmp, `${d}-${tag}${copy ? '-v323' : ''}`)
/** what the window shows of every project, unsaved text and terminal */
export const look = async (tag, w, t) => { const s = await js(`return {offline:g().wslBridgeOffline??null,repos:g().repos.map(r=>[r.path,r.executionHostId||'local']),worktrees:Object.values(g().worktreesByRepo).flat().map(x=>x.path),active:(g().activeWorktreeId||'').replace(/^.*?::/,''),drafts:Object.entries(g().editorDrafts||{}).map(([k,v])=>[((g().openFiles||[]).find(f=>f.id===k)?.filePath??k),v]),waiting:Object.values(g().strandedEditorDrafts||{}).flat().map(d=>d.dirtyDraftContent),tabs:Object.entries(g().tabsByWorktree||{}).filter(([,l])=>l.length).map(([k,l])=>[k.replace(/^.*?::/,''),l.map(x=>[x.title,!!x.ptyId])]),hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses().catch(()=>[])).map(x=>x.distro+'='+x.state),screen:document.body.innerText.replace(/\\n+/g,' | ').slice(0,1500)}`).catch((e) => ({ error: String(e) })); await q.shot(`${tag}-${t}`.replace(/\W+/g, '-')); log(`LOOK ${t}: distro running ${q.running().split(',').includes('qarun')} ${short(s, 5000)}`); return s }
/** host: also adds the WSL host in v1.4.323, so the projects are offered for a move but stay */
export async function make(tag, w, { host = false, never = false, extra = null } = {}) {
  if (!existsSync(join(OLD, 'out', 'main', 'index.js'))) throw new Error('SETUP: no v1.4.323 build'); const P = places(w); q.hold('qarun'); log(q.guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); log('second worktree ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', '-C', `/home/u/${w}/cw`, 'worktree', 'add', '-q', '-b', 'side', `/home/u/${w}/side`))
  for (const d of [P.drive, P.plain]) { mkdirSync(d, { recursive: true }); git(d, 'init', '-q', '-b', 'main'); q.ps(`Set-Content '${d}\\a.txt' 'base ${d.split('\\').pop()}'`); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'base') }
  use(OLD); await step('v1.4.323 start', () => q.startApp(tag, off)); await step('settings', q.basics); await js(`await g().updateSettings({experimentalWslHosts:true,worktreeVisibilityDefaults:{external:'show'}});await zz(1500);return g().settings.experimentalWslHosts`).then((x) => log('WSL hosts on, as by default: ' + x)).catch(String)
  for (const k of ['plain', 'drive', 'distro']) { const r = await step('add ' + k, () => js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);if(!r)return null;if(A.k==='drive')await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await g().updateRepo(r.id,{externalWorktreeVisibility:'show'}).catch(()=>{});await g().fetchWorktrees(r.id);await zz(1500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P[k], k })); if (!Array.isArray(r)) throw new Error(`SETUP: v1.4.323 did not add ${k}`) }
  // guest-811.sh also makes the repo "ok": added here, never opened in any run
  if (never) await step('add ok, never opened', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);if(!r)return null;await g().fetchWorktrees(r.id);await zz(1500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P.distro.replace(/cw$/, 'ok') })).then((r) => { if (!Array.isArray(r) || !r.length) throw new Error('SETUP: v1.4.323 did not add ok') })
  if (host) await step('add host', () => q.addHost('qarun'), 300)
  if (extra) await extra(P)
  for (const k of ['plain', 'drive', 'worktree', 'distro']) { const o = await openIt(P[k]); if (!o?.id) throw new Error('SETUP: not listed ' + k); log(`terminal ${k} ` + short(await terminal())); await keys(`echo OLDTERM${k}`); const W = await q.win(); await W.press('Enter', 13); await W.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); await sleep(1500); if (k !== 'plain') { await keys('seq 60'); await W.press('Enter', 13); await W.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }) } W.close(); await sleep(2500); const f = o.path + (o.path.includes('/') ? '/a.txt' : '\\a.txt'); log(`text ${k} ` + short(await step('text ' + k, () => edit(f, o.id, 'a.txt', `TEXT${k}${w}`)), 600)) }
  for (let i = 0; i < 30 && !['plain', 'drive', 'worktree', 'distro'].every((k) => stored(tag, `TEXT${k}${w}`).length); i++) await sleep(2000); log('texts on disk ' + short(['plain', 'drive', 'worktree', 'distro'].map((k) => [k, stored(tag, `TEXT${k}${w}`)]))); await sleep(8000); const s = await look(tag, w, 'v1.4.323 before it is closed'); if (globalThis.NORMAL_QUIT) await endNormally(); else log('ended by force ' + String(await q.killApp().catch(String)).slice(0, 60)); await sleep(3000)
  for (const d of FOLDERS) { rmSync(at(tag, d, true), { recursive: true, force: true }); cpSync(at(tag, d), at(tag, d, true), { recursive: true, filter: (p) => !/Singleton|lockfile$/i.test(p) }) } log('profile copied'); return { P, before: s }
}
let used = false
export function back(tag) { if (globalThis.NORMAL_QUIT && !used) { used = true; return log('v1.4.323 profile as it was left by the normal quit, Orca processes still there: ' + q.ps(`(Get-CimInstance Win32_Process | ? { $_.CommandLine -match 'ud-${tag}|home-${tag}' } | % { $_.Name + ' ' + $_.ProcessId }) -join ', '`)) } for (const d of FOLDERS) { rmSync(at(tag, d), { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }); cpSync(at(tag, d, true), at(tag, d), { recursive: true }) } log('v1.4.323 profile put back') }
/** a first start of the build under test on the profile; how: offline, online, or stopped (offline with the distro stopped) */
export async function update(tag, w, how) {
  use(NEW); asPrerelease(); if (how === 'stopped') { for (let i = 0; i < 5 && q.running().split(',').includes('qarun'); i++) await q.stopDistro('qarun'); if (q.running().split(',').includes('qarun')) throw new Error('SETUP: the distro does not stay stopped') } else q.hold('qarun')
  await step(`first start after the update, ${how}`, () => q.startApp(tag, { ...off, ORCA_QA_WSL_BRIDGE_OFFLINE: how === 'online' ? 'off' : 'on' })); await sleep(15000); return look(tag, w, `after the update, ${how}`)
}
/** only shows that the profile can be made and opened; judges nothing */
export async function prep() { app(); const tag = 'upd', w = 'upd1'; try { const { P } = await make(tag, w); for (const how of ['offline', 'online', 'stopped']) { try { back(tag); await update(tag, w, how); for (const k of ['distro', 'worktree', 'drive', 'plain']) { const o = await openIt(P[k]).catch(String); await sleep(4000); await look(tag, w, `${how}, ${k} opened`); log(`opened ${k} ${short(o)}`) } } catch (e) { log(`PREP ${how} THREW ${e.stack}`); await q.shot('threw-' + how).catch(() => '') } await q.killApp().catch(() => ''); await sleep(3000) } } catch (e) { log('PREP THREW ' + e.stack); await q.shot('threw-prep').catch(() => '') } await q.killApp().catch(() => ''); process.exit(0) }
