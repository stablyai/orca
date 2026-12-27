// #87401: P1 moved to its WSL host with an old chat left on Windows, P2 not moved, offline forced on: checkpoints of the old chat, P2 offline, no terminal for P1's old workspace, port scan and folder change leave P1's old folder alone
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { DLG, cases, openDialog, settled, start, verdict } from './mv.mjs'
import { OFF, shown } from './no-node.mjs'
import { linuxAgent } from './paired.mjs'
import { use } from './settle.mjs'
const { log, js, sleep, step } = q, D = 'qarun', J = (x, n = 2500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), up = () => q.running().split(',').includes(D)
const TRACE = join(q.out, 'trace-moved.jsonl'), PRE = { QA_PRELOAD: join(q.here, 'trace-wsl.cjs'), QA_TRACE: TRACE }, FORCED = { ORCA_WSL_MOVE_AUTO: '0', ORCA_QA_WSL_BRIDGE_OFFLINE: 'on', ...PRE }
const inside = (c, u = 'root') => { const r = spawnSync('wsl.exe', ['-d', D, '-u', u, '--cd', '/', '--exec', 'bash', '-s'], { input: c + '\n', encoding: 'utf8', timeout: 90000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const trace = (from) => existsSync(TRACE) ? readFileSync(TRACE, 'utf8').split('\n').filter(Boolean).map((x) => { try { return JSON.parse(x) } catch { return null } }).filter((x) => x && x.t >= from) : []
const touch = (from, kind, p) => trace(from).filter((x) => kind.test(x.k) && x.a.replaceAll('/', '\\').toLowerCase().includes(p.toLowerCase()))
const lines = (l) => l.slice(0, 12).map((x) => `\n  ${new Date(x.t).toISOString().slice(11, 23)} ${x.k} ${x.a.slice(0, 160)} < ${(x.s.match(/at (?:async )?([\w.$]+) /g) || []).slice(0, 7).join(' ')}`).join('')
const quiet = async (t) => { log(`stop: ${await q.stopDistro(D)}`); if (up()) return verdict(`${t}: stays stopped`, null, 'the distro does not stop'); let s = null; const t0 = Date.now(); while (Date.now() - t0 < 60000 && s === null) { if (up()) s = Date.now() - t0; await sleep(700) } log(`${t}: running after 60 s [${q.running()}]${s === null ? '' : '\n' + lines(trace(t0))}`); verdict(`${t}: the stopped distro stays stopped for 60 s`, s === null, s ?? '') }
async function ports(t, w, P, from) {
  const srv = spawn(process.execPath, [`${P}\\qa-server.cjs`], { cwd: P, env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH }, stdio: 'ignore', windowsHide: true }); await sleep(5000)
  try {
    await js(`g().setRightSidebarOpen(true);g().setRightSidebarTab('ports');await zz(6000);return 1`); const r = []
    for (let i = 0; i < 3; i++) { r.push(await js(`const x=await window.api.workspacePorts.scan({fresh:true}).catch(e=>'ERR '+e.message);return x.ports?{n:x.ports.length,why:x.unavailableReason??null,own:x.ports.filter(p=>p.port===48731)}:x`)); await sleep(8000) }
    await q.shot(`${t}-ports`.replace(/\W+/g, '-')); const real = touch(from, /realpath/, `\\${w}\\cw`), other = touch(from, /realpath/, `\\${w}\\ok`); log(`PORTS ${t}: scans ${J(r)}\n  view ${J(await js(`return document.body.innerText.split('\\n').filter(x=>/48731/.test(x)).slice(0,5)`))}\n  real-path lookups under P1: ${real.length}${lines(real)}\n  under P2: ${other.length}${lines(other)}`)
    return { scans: r.filter((x) => x?.own).length, owner: r.at(-1)?.own?.[0]?.owner ?? r.at(-1)?.own ?? null, real: real.length, other: other.length } } finally { srv.kill() } }
const refs = (w) => inside(`git -c safe.directory='*' -C /home/u/${w}/cw for-each-ref --format='%(refname)' refs/orca/checkpoints`).split('\n').filter(Boolean)
const disk = (w) => inside(`cd /home/u/${w}/cw && echo "a.txt: $(paste -sd, a.txt); $(ls new-* 2>/dev/null | paste -sd,)"`)
const shells = (d) => inside(`for p in /proc/[0-9]*; do [ "$(readlink $p/cwd)" = "${d}" ] && echo "$(cat $p/comm)"; done; true`).split('\n').filter((x) => /sh$/.test(x)).length
async function all(control) {
  const w = 'mc' + Date.now().toString(36).slice(-4), P = `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\cw`, P2 = P.replace(/cw$/, 'ok'), L = `/home/u/${w}/cw`
  use(q.root); q.hold(D); linuxAgent(); log(q.guest(D, 'guest-811.sh', w, 'unused' + w, '', '')); log(inside(`cd ${L}; echo "require('http').createServer((a,b)=>b.end('qa')).listen(48731,'127.0.0.1')" > qa-server.cjs; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm server; git log --oneline | wc -l`, 'u'))
  await step('start app', () => q.startApp(w, OFF)); await step('settings', q.basics); const ids = []
  for (const p of [P, P2]) ids.push(await js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return (g().worktreesByRepo[r.id]||[])[0]?.id`, { p })); log('added ' + J(ids)); await openIt(P)
  for (let i = 0; i < 3; i++) { const r = await step('new chat', () => q.newChat('turn-1 edit-1'), 700); if (!/NOCARD|NOCHAT/.test(J(r))) break; await q.esc(); await sleep(4000) } await sleep(8000); await step('second message', () => q.say('turn-1 edit-2', 12000), 500); log(`before the move: ${disk(w)}, checkpoints ${refs(w).length}`); await q.shot('chat-before'); if (!/edited 2/.test(disk(w)) || !refs(w).length) throw new Error('SETUP: no chat with a changed file and a checkpoint')
  await step('add host', () => q.addHost(D), 400); const d = await openDialog(); if (!d) throw new Error('SETUP: no move dialog')
  log('leave P2 ' + await q.click(q.rect(`[...(${DLG}).querySelectorAll('[role=checkbox]')].find(c=>/^ok\\b/.test(c.closest('li')?.innerText.trim()||''))`))); const e = await settled(); log('dialog ' + J(e?.rows)); if (!e?.rows?.some((r) => /^cw/.test(r[0]) && r[1] === 'true') || !e.rows.some((r) => /^ok/.test(r[0]) && r[1] === 'false')) throw new Error('SETUP: P1 alone is not ticked'); await start(); await q.leaveSettings()
  const have = await js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`); log('after the move ' + J(have)); if (!have.includes(L) || !have.includes(P2) || have.includes(P)) throw new Error('SETUP: P1 not moved alone')
  await sleep(8000); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold(D); let from = Date.now(); await step('start, offline forced on', () => q.startApp(w, FORCED)); await sleep(15000); log(`flag ${J(await js('return g().wslBridgeOffline??null'))}, moved ${J(await q.moved())}`)
  const part = async (t, f) => { log(`\n##### ${t}`); try { await f() } catch (x) { verdict(t, null, 'THREW ' + (x.stack || x)); await q.shot('threw-' + t.slice(0, 1)).catch(() => '') } }
  await part('A checkpoint of the old chat', async () => {
    const t = 'A checkpoint of the old chat'; log('old chat ' + J(await q.openMoved('cw'))); await sleep(4000); const r0 = refs(w); log('turn ' + J(await q.say('turn-1 edit-7', 15000))); await sleep(5000); const d1 = disk(w), r1 = refs(w); await q.shot('A-turn'); log(`after the turn: ${d1}; checkpoints ${r0.length} -> ${r1.length}, new ${J(r1.filter((x) => !r0.includes(x)))}`); if (!/edited 7/.test(d1)) return verdict(t, null, 'the turn did not change the file')
    const b = await step('restore to before edit-7', () => q.rewind('edit-7'), 1600); await sleep(4000); await q.shot('A-restored'); const d2 = disk(w), back = !/edited 7|new-7/.test(d2) && /edited 2/.test(d2), kept = r1.some((x) => !r0.includes(x)), said = readdirSync(q.out).filter((f) => /^app-/.test(f)).flatMap((f) => readFileSync(join(q.out, f), 'utf8').split('\n')).filter((x) => /checkpoint/i.test(x) || /BRIDGE_OFFLINE/.test(x)).slice(-8).map((x) => x.slice(0, 260)); log(`after the restore: ${d2}\n  app log ${said.join('\n  ')}`)
    if (control) verdict(`${t} on the control: refused`, kept || back ? null : true, { kept, back, b, said }); else verdict(`${t}: saved, and the file is back`, kept && back, { kept, back, b }) })
  await part('B P2 stays offline', async () => {
    const n0 = shells(`/home/u/${w}/ok`), o = await openIt(P2), x = await shown(), f = await js(`return await window.api.fs.readFile({filePath:A.f}).then(x=>'READ '+(x.content??'').slice(0,40),e=>'ERR '+e.message)`, { f: P2 + '\\a.txt' }), git = await js(`return await window.api.git.status({worktreePath:A.p,worktreeId:A.id}).then(x=>'READ '+JSON.stringify(x).slice(0,200),e=>'ERR '+e.message)`, { p: P2, id: ids[1] }), pty = await js(`return await window.api.pty.spawn({cols:80,rows:24,cwd:A.p,worktreeId:A.id}).then(x=>'STARTED '+JSON.stringify(x).slice(0,200),e=>'ERR '+e.message)`, { p: P2, id: ids[1] }); await sleep(4000); const n1 = shells(`/home/u/${w}/ok`); await q.shot('B')
    log(`B: ${J({ opened: o?.id, flag: x.flag, strip: x.strip, f, git, pty, shells: [n0, n1] })}`); verdict('B P2: no file, no Git, no terminal', x.flag === true && /^ERR/.test(f) && /offline/i.test(f) && /^ERR/.test(git) && /offline/i.test(git) && /^ERR/.test(pty) && n1 === n0, { f, git, pty, shells: [n0, n1] }) })
  await part('C terminal for the old workspace of P1', async () => {
    const n0 = shells(L), a = await js(`return await window.api.pty.spawn({cols:80,rows:24,cwd:A.p,worktreeId:A.id}).then(x=>'STARTED '+JSON.stringify(x).slice(0,300),e=>'ERR '+e.message)`, { p: P, id: ids[0] }), b = await js(`return await window.api.runtime.call({method:'terminal.create',params:{worktree:'id:'+A.id}}).then(x=>JSON.stringify(x).slice(0,400),e=>'ERR '+e.message)`, { id: ids[0] }); await sleep(4000); const n1 = shells(L)
    const none = !/^STARTED/.test(a) && !/"ok":true/.test(b) && n1 === n0; verdict(`C no terminal starts for P1's old workspace, the refusal names the host${control ? ' (control)' : ''}`, none && /now runs on its qarun WSL host/.test(a), { window: a, runtime: b, shells: [n0, n1] }) })
  await part('D ports, offline forced', async () => { await openIt(P2); const x = await ports('D offline forced', w, P, from); verdict('D offline forced: no real-path lookup under P1', x.scans >= 2 ? x.real === 0 : null, x) })
  await part('end, offline forced', () => quiet('offline forced'))
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold(D); from = Date.now(); await step('start, offline not forced', () => q.startApp(w, { ...OFF, ...PRE })); await sleep(15000); log(`flag ${J(await js('return g().wslBridgeOffline??null'))}`)
  await part('D ports, offline not forced', async () => { await openIt(P2); const x = await ports('D offline not forced', w, P, from), t = 'D offline not forced'; if (control) verdict(`${t}, control: the logging sees lookups under P1`, x.scans >= 2 && x.real > 0 ? true : null, x); else verdict(`${t}: no real-path lookup under P1`, x.scans >= 2 && x.other > 0 ? x.real === 0 : null, x) })
  await part('E workspace folder changed', async () => {
    const t0 = Date.now(); log('settings ' + J(await js(`const s=g().settings,b=[s.workspaceDir,s.nestWorkspaces];await g().updateSettings({nestWorkspaces:true});await zz(4000);return b`))); const t1 = Date.now(); log('changed ' + J(await js(`await g().updateSettings({workspaceDir:A.d});await zz(6000);return g().settings.workspaceDir`, { d: `C:\\qa-ws-${w}` })))
    const all = touch(t0, /mkdir/, '\\'), one = all.filter((x) => /[\\/]cw([\\/ ]|$)/.test(x.a)), two = all.filter((x) => /[\\/]ok([\\/ ]|$)/.test(x.a)); log(`FOLDERS made on the share since the first change: ${all.length}${lines(all)}\n  P1 ${one.length} (${one.filter((x) => x.t >= t1).length} after the folder change), P2 ${two.length}; on disk ${inside(`ls -d /home/u/orca/workspaces/* 2>&1`)}`)
    if (control) verdict('E control: a folder is made for P1', one.length ? true : null, { p1: one.length, p2: two.length }); else verdict('E no folder is made for P1, one for P2', two.length ? one.length === 0 : null, { p1: one.length, p2: two.length }) })
  log('F not run: the app gives a move back only after the distro was registered again (a new WSL host), there is no way to undo it in this state')
  await part('end, offline not forced', () => quiet('offline not forced'))
}
export const run = (control) => { app(); return cases(['moved old chat', () => all(control)]) }
