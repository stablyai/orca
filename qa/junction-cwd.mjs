// #90821: in which ways does a chat in the real app get a working folder that runs through a junction or link, and what does a rewind do there after the link leads elsewhere?
import { existsSync, mkdirSync, readFileSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
const { log, js, sleep, step } = q, J = (x, n = 1500) => String(typeof x === 'string' ? x : JSON.stringify(x)).slice(0, n), D = 'qarun', out = []
const git = (d, ...a) => q.sh('git', ['-C', d, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', ...a])
const bash = (c) => { const r = spawnSync('wsl.exe', ['-d', D, '-u', 'u', '--cd', '/', '--exec', 'bash', '-s'], { input: 'set -e\n' + c + '\n', encoding: 'utf8', timeout: 120000, windowsHide: true }); if (r.status) throw new Error('SETUP bash: ' + r.stderr); return r.stdout.trim() }
const rows = (tag) => { const o = []; for (const f of q.stateFiles(tag).filter((f) => /\.(db|sqlite)$/.test(f))) try { const db = new DatabaseSync(f, { readOnly: true }); try { if (db.prepare("select 1 from sqlite_master where name='journal_rewind_checkpoints'").get()) o.push(...db.prepare('select * from journal_rewind_checkpoints order by captured_at').all()) } finally { db.close() } } catch (e) { o.push({ file: f, error: String(e).slice(0, 200) }) } return o }
const chat = async (t) => { let c; for (let i = 0; i < 4; i++) { c = await step('chat', () => q.newChat(t), 250); if (!/NOCARD|NOCHAT/.test(J(c))) return; await q.esc(); await sleep(4000) } throw new Error('SETUP: no chat') }
const text = (f) => { try { return readFileSync(f, 'utf8').trim().replace(/\r?\n/g, ',') } catch (e) { return e.code } }
/** add: how the project gets there; opens: the folder the chat should be in */
async function one(name, how) {
  const id = 'j' + Date.now().toString(36).slice(-5), wsl = /home link/.test(name), root = `C:\\qaj\\${id}`, A = `${root}\\one\\A`, B = `${root}\\two\\A`, link = `${root}\\J`, uncOf = (p) => `\\\\wsl.localhost\\${D}${p.replaceAll('/', '\\')}`, H = `/home/u/${id}`
  const P = wsl ? { first: uncOf(H + '/one/A'), second: uncOf(H + '/two/A'), link: uncOf(H + '/J') } : { first: A, second: B, link }; log(`\n##### ${name}`)
  if (wsl) bash(`mkdir -p ${H}/one/A ${H}/two; cd ${H}/one/A; git init -q -b main; echo base > a.txt; git add .; git -c user.name=qa -c user.email=qa@example.invalid commit -qm base; ln -s one/A ${H}/J`)
  else { mkdirSync(A, { recursive: true }); mkdirSync(`${root}\\two`); writeFileSync(join(A, 'a.txt'), 'base\n'); git(A, 'init', '-q', '-b', 'main'); git(A, 'add', '-A'); git(A, 'commit', '-qm', 'base'); mkdirSync(`${root}\\ws1`); symlinkSync(how.base ? `${root}\\ws1` : A, link, 'junction') }
  const turn = () => { if (wsl) return bash(`cp -r ${H}/one/A ${H}/two/A; echo MINE > ${H}/two/A/a.txt; ln -sfn two/A ${H}/J`); const from = how.base ? join(root, 'ws1') : A, to = how.base ? join(root, 'ws2') : B; if (how.base) { mkdirSync(to); mkdirSync(join(to, how.sub)); writeFileSync(join(to, how.sub, 'a.txt'), 'MINE\n') } else { git(A, 'worktree', 'add', '-q', '-b', 'other', B); writeFileSync(join(B, 'a.txt'), 'MINE\n') } rmdirSync(link); symlinkSync(to, link, 'junction'); return from + ' -> ' + to }
  await step('start app', () => q.startApp(id, { ORCA_WSL_MOVE_AUTO: '0' })); await step('settings', q.basics)
  try {
    const p = await step('add', () => q.addProject(how.real ? P.first : P.link, how.kind), 500); if (!p?.id) throw new Error('SETUP: not added'); let open = p.wt[0]
    if (how.toGit) log('made a Git project ' + J(await js(`const r=await g().updateRepo(A.id,{kind:'git'});await zz(3000);await g().fetchWorktrees(A.id).catch(()=>{});await zz(3000);const x=g().repos.find(r=>r.id===A.id);return {r,kind:x?.kind,path:x?.path,wt:(g().worktreesByRepo[A.id]||[]).map(w=>w.id)}`, { id: p.id }))); if (how.toGit) open = await js(`return (g().worktreesByRepo[A.id]||[])[0]?.id`, { id: p.id })
    if (how.base) { const w = await step('create workspace', () => js(`await g().updateRepo(A.id,{worktreeBasePath:A.base});await zz(1500);const x=await g().createWorktree({repoId:A.id,name:'wt1'}).catch(e=>({error:String(e?.message||e)}));await zz(6000);return {id:x?.worktree?.id,path:x?.worktree?.path,error:x?.error,listed:(g().worktreesByRepo[A.id]||[]).map(w=>w.path)}`, { id: p.id, base: P.link }), 700); if (!w?.id) throw new Error('SETUP: no workspace'); open = w.id; how.sub = w.path.replaceAll('/', '\\').split('\\ws1\\')[1] ?? w.path.replaceAll('/', '\\').split('\\J\\')[1] ?? 'wt1' }
    await js(`g().setActiveWorktree(A.id);await zz(5000);return 1`, { id: open }); await chat('turn-1 edit-1'); await sleep(3000); await step('say', () => q.say('turn-1 edit-2'), 200); await sleep(5000)
    const saved = rows(id); log('ROWS ' + J(saved, 2500)); const cwd = [...new Set(saved.map((r) => r.cwd))], through = cwd.length > 0 && cwd.every((c) => /[\\/]J([\\/]|$)/.test(c)); log('project saved as ' + p.path + ', workspace ' + open)
    const real = how.base ? join(root, 'ws1', how.sub, 'a.txt') : join(P.first, 'a.txt'); log('file before ' + text(real)); log('link moved ' + turn()); const mine = how.base ? join(root, 'ws2', how.sub, 'a.txt') : join(P.second, 'a.txt'), was = [text(real), text(mine)]; await sleep(3000)
    const r = await step('rewind chat and files to before edit-2', () => q.rewind('edit-2'), 1500); await q.shot(id); const now = [text(real), text(mine)]
    out.push(`RESULT ${name}: cwd ${J(cwd)} ${cwd.length ? (through ? 'THROUGH THE LINK' : 'the real folder') : 'NO ROW'}; linkedFolder ${J([...new Set(saved.map((x) => x.linked_folder))])}; after the link moved: files box ${r?.files}${r?.dis ? ' (off)' : ''}, first folder ${now[0] === was[0] ? 'unchanged' : 'now ' + now[0]}, second folder ${now[1] === was[1] ? 'unchanged' : 'OVERWRITTEN ' + now[1]}; says ${J([r?.dialog ?? r, r?.left], 900)}`); log(out.at(-1))
  } catch (e) { await q.shot(id + '-threw').catch(() => ''); out.push(`NO RESULT ${name}: ${e.stack?.slice(0, 500)}`); log(out.at(-1)) } finally { await step('kill', async () => (await q.killApp()).slice(0, 40)).catch(() => '') }
}
export async function run() {
  app(); log('stand-in agent ' + q.buildAgent()); q.hold(D); log('git: ' + q.sh('git', ['config', '--global', '--add', 'safe.directory', '*'])); log(bash('git config --global --get user.name || true; rm -f /usr/local/bin/claude 2>/dev/null || true'))
  for (const [n, h] of [['added as a Git project', { kind: 'git' }], ['added as a folder', { kind: 'folder' }], ['saved with the link path, now a Git project', { kind: 'folder', toGit: true }], ['workspace made by Orca below a junction', { kind: 'git', real: true, base: true }], ['home link, added as a Git project', { kind: 'git' }], ['home link, added as a folder', { kind: 'folder' }]]) await one(n, h)
  log('\n' + out.join('\n')); process.exit(0)
}
