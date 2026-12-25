// #80532: a project in qarun that still has a saved workspace at a path in qastop, no longer listed by Git; qastop is stopped; automatic move
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { asPrerelease } from './released.mjs'
import { editDomain, editSession } from './session-edit.mjs'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, ON = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }
const journal = (tag) => q.stateFiles(tag).filter((f) => /orcad-migration-cutovers-wsl[\\/].*\.json$/.test(f)).map((f) => (readFileSync(f, 'utf8').match(/"(phase|initiator)":\s*"[^"]*"/g) || []).join(' '))
const record = (tag) => q.stateFiles(tag).filter((f) => /orchestrator.*\.json$/i.test(f)).map((f) => readFileSync(f, 'utf8').replace(/\s+/g, ' ').slice(0, 900))
// every saved key that names the leftover folder
const rows = (tag, name) => { const o = []; for (const f of q.stateFiles(tag).filter((f) => /profile-state\.db$/.test(f))) { const db = new DatabaseSync(f, { readOnly: true }); for (const { name: t } of db.prepare("select name from sqlite_master where type='table'").all()) for (const r of db.prepare(`select * from "${t}"`).iterate()) { const x = Object.values(r).map((v) => v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : String(v)), k = x.filter((v) => v.length < 200 && v.includes(name)); const n = x.reduce((a, v) => a + v.split(name).length - 1, 0); if (n) o.push(`${t}[${(k[0] || r.domain || '').slice(0, 150)}] x${n}`) } db.close() } return o }
const stop = async (d) => { for (let i = 0; i < 4 && q.running().includes(d); i++) await step('stop ' + d, () => q.stopDistro(d)); return !q.running().includes(d) }
const list = () => js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`)
export async function run(...cases) { app(); let i = 0; for (const [how, auto = true] of cases) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; try { await one('lr' + id, 'l' + id, how, auto) } catch (e) { log('CASE THREW ' + e.stack); try { await q.killApp() } catch {} } } process.exit(0) }
// how: gone = its folder in qastop was deleted, kept = the folder is still there
async function one(tag, w, how, auto) {
  log(`##### leftover workspace, folder ${how}, ${auto ? 'automatic' : 'manual'} move`); const P = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, L = `/home/u/${w}/cw`, B = `\\\\wsl.localhost\\qastop\\home\\u\\left${w}`, name = 'left' + w
  q.hold('qarun'); q.hold('qastop'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
  await step('add project, Git for Windows', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P }))
  log('worktree in qastop: ' + q.ps(`git config --global --add safe.directory '*'; git -C '${P}' worktree add -b ${name} '${B.replaceAll('\\', '/')}' 2>&1 | Out-String; git -C '${P}' worktree list`)); await step('listed', () => js(`const r=g().repos.find(r=>r.path===A.p);await g().fetchWorktrees(r.id);await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P }))
  log('open it ' + JSON.stringify(await openIt(B))); await step('name it, open a file there', () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase().endsWith('/'+A.n.toLowerCase()));if(!w)return 'NOT LISTED';await g().updateWorktreeMeta(w.id,{displayName:'Leftover',comment:'keep'});await g().openFile({filePath:w.path+'\\\\a.txt',relativePath:'a.txt',worktreeId:w.id,language:'plaintext',mode:'edit'});await zz(3000);return w.id`, { n: name })); await step('open the project', () => openIt(P)); await step('add host', () => q.addHost('qarun'), 300); await q.sleep(5000); await step('quit', () => q.quitApp())
  log('unlisted: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', `cd ${L} && rm -rf .git/worktrees/${name}* && git worktree list`) + (how === 'gone' ? q.wsl('-d', 'qastop', '-u', 'u', '--', 'rm', '-rf', '/home/u/' + name) : '')); let saved = rows(tag, name); log(`saved rows of the leftover workspace: ${JSON.stringify(saved)}`)
  if (!await stop('qastop')) return log('SETUP: qastop does not stop, case not run')
  asPrerelease(); await step('start', () => q.startApp(tag, auto ? ON : OFF)); const t0 = Date.now(); let b = [], last = '', moved = false; const at = () => Math.round((Date.now() - t0) / 1000); const poll = () => { const r = q.running(); if (r.includes('qastop')) b.push(at()); return r }
  await q.sleep(10000); poll(); log(`Orca lists ${JSON.stringify(await list())}, saved ${JSON.stringify(rows(tag, name))}, qastop seen running before the move ${b.length > 0}`)
  await js(`window.__ed=[];window.api.wslMove.onProgress(e=>window.__ed.push(JSON.stringify(e).slice(0,400)));return 1`); if (auto) log('open the project ' + JSON.stringify(await openIt(P))); let m = null; if (!auto) m = q.moveAll('qarun').catch((e) => String(e.message))
  let opened = Date.now(); while (Date.now() - t0 < (auto ? 420000 : 150000)) { const r = poll(); let x = null, p = []; try { x = await Promise.race([list(), q.sleep(5000)]); moved = !!x?.includes(L); p = await Promise.race([js('return window.__ed||[]'), q.sleep(5000)]) || [] } catch {} const s = JSON.stringify([r, moved, journal(tag), record(tag).map((x) => (x.match(/"state": ?\{[^}]*\}/g) || []).join(' ')), p.slice(-2)]); if (s !== last) { log(`${at()} s ${s.slice(0, 1200)}`); last = s } if (moved) break; if (auto && Date.now() - opened > 90000) { opened = Date.now(); await openIt(P).catch(() => {}) } await q.sleep(1000) }
  for (let i = 0; i < 15; i++) { poll(); await q.sleep(1000) } if (m) log('dialog ' + JSON.stringify(await Promise.race([m, q.sleep(20000)])).slice(-900)); await q.shot(tag + '-end')
  const why = readdirSync(q.out).filter((f) => f.startsWith(`app-${tag}-`)).flatMap((f) => readFileSync(join(q.out, f), 'utf8').split('\n').filter((l) => /wsl-move|pause/i.test(l))).slice(-15); log('APP LOG\n' + why.map((l) => l.slice(0, 260)).join('\n')); log('RECORD ' + record(tag).join('\n')); log(`RESULT leftover ${how}, ${auto ? 'automatic' : 'manual'}: moved ${moved}, qastop started ${b.length > 0}${b.length ? ` (seen at ${b[0]} to ${b.at(-1)} s)` : ''}, leftover rows in the setup ${saved.length}`)
  await step('kill', async () => { await q.sleep(5000); return (await q.killApp()).slice(0, 40) })
}
