// #80532: a project in qarun that still has a saved workspace at a path in qastop, no longer listed by Git; qastop is stopped; automatic move
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { asPrerelease } from './released.mjs'
import { editDomain } from './session-edit.mjs'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
const { step, log, js, guest } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, ON = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }
const journal = (tag) => q.stateFiles(tag).filter((f) => /orcad-migration-cutovers-wsl[\\/].*\.json$/.test(f)).map((f) => (readFileSync(f, 'utf8').match(/"(phase|initiator)":\s*"[^"]*"/g) || []).join(' '))
const record = (tag) => q.stateFiles(tag).filter((f) => /orchestrator.*\.json$/i.test(f)).map((f) => readFileSync(f, 'utf8').replace(/\s+/g, ' ').slice(0, 900))
// every saved key that names the leftover folder
const rows = (tag, name) => { const o = []; for (const f of q.stateFiles(tag).filter((f) => /profile-state\.db$/.test(f))) { const db = new DatabaseSync(f, { readOnly: true }); for (const { name: t } of db.prepare("select name from sqlite_master where type='table'").all()) for (const r of db.prepare(`select * from "${t}"`).iterate()) { const x = Object.values(r).map((v) => v instanceof Uint8Array ? Buffer.from(v).toString('utf8') : String(v)), k = x.filter((v) => v.length < 200 && v.includes(name)); const n = x.reduce((a, v) => a + v.split(name).length - 1, 0); if (n) o.push(`${t}[${(k[0] || r.domain || '').slice(0, 150)}] x${n}`) } db.close() } return o }
const stop = async (d) => { for (let i = 0; i < 4 && q.running().includes(d); i++) await step('stop ' + d, () => q.stopDistro(d)); return !q.running().includes(d) }
const list = () => js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`)
export async function run(...cases) { app(); let i = 0; for (const [how, auto = true] of cases) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; try { await one('lr' + id, 'l' + id, how, auto) } catch (e) { log('CASE THREW ' + e.stack); try { await q.killApp() } catch {} } } process.exit(0) }
// how: gone = no folder in qastop, kept = the folder is there, git = the folder is there and the path is spelled Git's way
// the running distros are read about four times a second by a process of its own, from before the start of Orca
const sampler = (file) => { const c = spawn(process.execPath, ['-e', `const{spawnSync}=require('child_process'),fs=require('fs');for(;;){const r=spawnSync('wsl.exe',['--list','--running','--quiet'],{encoding:'utf8',timeout:8000,windowsHide:true,env:{...process.env,WSL_UTF8:'1'}});fs.appendFileSync(${JSON.stringify(file)},Date.now()+' '+String(r.stdout).replace(/[\\0\\s]+/g,' ').trim()+'\\n');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,200)}`], { stdio: 'ignore', windowsHide: true }); return () => { c.kill(); return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').map((l) => [Number(l.split(' ')[0]), l.split(' ').slice(1)]) : [] } }
async function one(tag, w, how, auto) {
  log(`##### leftover workspace, folder ${how}, ${auto ? 'automatic' : 'manual'} move`); const P = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, L = `/home/u/${w}/cw`, B = `\\\\wsl.localhost\\qastop\\home\\u\\left${w}`, name = 'left' + w
  q.hold('qarun'); q.hold('qastop'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics)
  await step('add project, Git for Windows', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(2500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'windows-host'}});await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P }))
  log('folder in qastop: ' + (how === 'gone' ? 'none' : q.wsl('-d', 'qastop', '-u', 'u', '--', 'bash', '-c', `mkdir -p /home/u/${name} && echo kept > /home/u/${name}/a.txt && ls /home/u/${name}`)))
  await step('open the project', () => openIt(P)); await step('add host', () => q.addHost('qarun'), 300); await q.sleep(5000); await step('quit', () => q.quitApp())
  // the row itself: a copy of the project's own saved workspace, at a path in qastop. Git never listed it
  const key = editDomain(tag, 'worktreeMeta', (v) => { const own = Object.keys(v).find((k) => k.split('::').pop().replace(/\\/g, '/').toLowerCase().endsWith(`/${w}/cw`)); if (!own) return 'NO ROW TO COPY ' + JSON.stringify(Object.keys(v)); const k = own.split('::')[0] + '::' + (how === 'git' ? B.replaceAll('\\', '/') : B); v[k] = { ...v[own], instanceId: randomUUID(), displayName: 'Leftover', comment: 'keep' }; return k }); log('PLANTED ' + key); if (/^NO ROW/.test(key)) return log('SETUP: no row to copy, case not run')
  log('Git lists: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', '-C', L, 'worktree', 'list')); let saved = rows(tag, name); log(`saved rows of the leftover workspace: ${JSON.stringify(saved)}`)
  if (!await stop('qastop')) return log('SETUP: qastop does not stop, case not run')
  const T0 = Date.now(), samples = sampler(join(q.out, tag + '-running.txt')); asPrerelease(); await step('start', () => q.startApp(tag, auto ? ON : OFF)); const t0 = Date.now(); let b = [], last = '', moved = false; const at = () => Math.round((Date.now() - t0) / 1000); const poll = () => { const r = q.running(); if (r.includes('qastop')) b.push(at()); return r }
  await q.sleep(10000); poll(); log(`Orca lists ${JSON.stringify(await list())}, saved ${JSON.stringify(rows(tag, name))}, qastop seen running before the move ${b.length > 0}`)
  await js(`window.__ed=[];window.api.wslMove.onProgress(e=>window.__ed.push(JSON.stringify(e).slice(0,400)));return 1`); if (auto) log('open the project ' + JSON.stringify(await openIt(P))); let m = null; if (!auto) m = q.moveAll('qarun').catch((e) => String(e.message))
  let opened = Date.now(); while (Date.now() - t0 < (auto ? 420000 : 150000)) { const r = poll(); let x = null, p = []; try { x = await Promise.race([list(), q.sleep(5000)]); moved = !!x?.includes(L); p = await Promise.race([js('return window.__ed||[]'), q.sleep(5000)]) || [] } catch {} const s = JSON.stringify([r, moved, journal(tag), record(tag).map((x) => (x.match(/"state": ?\{[^}]*\}/g) || []).join(' ')), p.slice(-2)]); if (s !== last) { log(`${at()} s ${s.slice(0, 1200)}`); last = s } if (moved) break; if (auto && Date.now() - opened > 90000) { opened = Date.now(); await openIt(P).catch(() => {}) } await q.sleep(1000) }
  for (let i = 0; i < 15; i++) { poll(); await q.sleep(1000) } if (m) log('dialog ' + JSON.stringify(await Promise.race([m, q.sleep(20000)])).slice(-900)); await q.shot(tag + '-end')
  const why = readdirSync(q.out).filter((f) => f.startsWith(`app-${tag}-`)).flatMap((f) => readFileSync(join(q.out, f), 'utf8').split('\n').filter((l) => /wsl-move|pause/i.test(l))).slice(-15); log('APP LOG\n' + why.map((l) => l.slice(0, 260)).join('\n')); log('RECORD ' + record(tag).join('\n')); const S = samples(), up = S.filter(([, l]) => l.includes('qastop')).map(([t]) => Math.round((t - T0) / 1000)); log(`running distros read ${S.length} times, qastop in ${up.length}${up.length ? `, first ${up[0]} s, last ${up.at(-1)} s after the start of Orca` : ''}`); log('saved rows at the end ' + JSON.stringify(rows(tag, name))); log(`RESULT leftover ${how}, ${auto ? 'automatic' : 'manual'}: moved ${moved}, qastop started ${up.length > 0}, leftover rows in the setup ${saved.length}`)
  await step('kill', async () => { await q.sleep(5000); return (await q.killApp()).slice(0, 40) })
}
