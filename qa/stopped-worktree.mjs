// #83497/#83522/#83688: a C:\ project with worktrees in a stopped distro. checks: a worktree's workspace opened with the Checks panel visible. removal: a removal that a closed Orca left unfinished. No agent, no WSL host
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { recorder } from './bridge-drop.mjs'
import { recordEnd } from './settle.mjs'
import { menu } from './missing-workspace-texts.mjs'
const { step, log, js, sleep, sh } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 3000) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun'), B = 'C:\\qastw', R = `${B}\\repo`, tag = 'stw'
const git = (d, ...a) => sh('git', ['-C', d, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', ...a], 120000).trim(), inside = (c) => q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '-c', c).trim(), U = (n) => `\\\\wsl.localhost\\qarun\\home\\u\\${n}`
const stop = async (t) => { for (let k = 0; k < 5 && up(); k++) await step(`${t}: stop the distro`, () => q.stopDistro('qarun')); if (up()) throw new Error('SETUP: the distro does not stay stopped') }
const record = () => { for (const f of q.stateFiles(tag).filter((f) => /orca-worktree-removals\.json$/.test(f))) try { return JSON.parse(readFileSync(f, 'utf8')).removals.map((r) => ({ path: r.worktreePath, trash: r.trashPath ?? null, force: r.force, failure: r.failure ?? null })) } catch (e) { return [String(e)] } return [] }
const listed = (n) => js(`return Object.values(g().worktreesByRepo).flat().filter(w=>w.path.endsWith(A.n)).map(w=>[w.path,w.id])`, { n }).catch(() => null)
const card = (n) => q.click(q.rect(`[...document.querySelectorAll('[data-worktree-id]')].find(e=>e.getClientRects().length&&decodeURIComponent(e.dataset.worktreeId).endsWith('${n}'))`))
const follow = async (ms) => { const l = [], t0 = Date.now(); while (Date.now() - t0 < ms) { const u = up(); if (l.at(-1)?.[1] !== u) l.push([Date.now() - t0, u]); await sleep(300) } return l }
const panel = () => js(`return {open:g().rightSidebarOpen,tab:g().rightSidebarTab,active:(g().activeWorktreeId||'').replace(/^.*?::/,''),tabs:(g().tabsByWorktree[g().activeWorktreeId]||[]).length,text:document.body.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(-700)}`).catch(String)
const starts = (rec, from, to) => { const f = join(rec.dir, 'process-starts-wsl.txt'); return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => l.startsWith('OTHER') && !/--list|--status|wslhost/.test(l)).filter((l) => { const t = l.match(/\d\d:\d\d:\d\d\.\d+/)?.[0]; return t >= from && t <= to }).slice(0, 12).map((l) => l.slice(0, 260)) : ['no record'] }, now = () => new Date().toISOString().slice(11, 23), marks = []
const appLog = () => readdirSync(q.out).filter((f) => f.startsWith(`app-${tag}`)).sort().map((f) => readFileSync(join(q.out, f), 'utf8')).join('\n')
const cases = {
  /** the workspace stays in front with the Checks panel visible, without a terminal or a file of the distro; nothing is clicked after the stop, so any start is Orca's own */
  async panel() {
    for (const t of [1, 2]) {
      q.hold('qarun'); const w = await openIt(U('stw-a')); if (!w?.id) throw new Error('SETUP: the worktree is not listed'); await js(`for(const t of [...(g().tabsByWorktree[A.id]||[])])g().closeTab(t.id);for(const f of [...g().openFiles].filter(f=>f.worktreeId===A.id))g().closeFile(f.id);await zz(1500);g().setRightSidebarOpen(true);g().setRightSidebarTab('checks');await zz(8000);return 1`, { id: w.id }); const p0 = await panel(); log(`panel ${t}, distro runs ` + short(p0)); if (!/stw-a$/.test(p0.active) || p0.tabs) { log(`RESULT panel ${t}: SETUP, active ${p0.active}, terminals ${p0.tabs}`); continue }
      const at = now(); await stop(`panel ${t}`); const l = await follow(180000), p = await panel(); marks.push([`panel ${t}`, at, now()]); await q.shot(`panel-stopped-${t}`); log(`RESULT panel ${t}, workspace in front, Checks visible, nothing clicked, 180 s after the stop: distro ${l.some(([, u]) => u) ? 'STARTED' : 'stayed stopped'} ${short(l)}; active ${p.active}, terminals ${p.tabs}; ${short(p.text)}`)
    }
  },
  async checks() {
    // a workspace opened by a click also opens a terminal, and that is a click that may start the distro; so the workspace has a file of its own open and is left first
    for (const how of ['terminal kept closed', 'plain click']) {
      q.hold('qarun'); const w = await openIt(U('stw-a')); if (!w?.id) throw new Error('SETUP: the worktree is not listed'); await js(`await g().openFile({filePath:A.p+'\\\\a.txt',relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);for(const t of [...(g().tabsByWorktree[A.id]||[])])g().closeTab(t.id);await zz(1500);g().setRightSidebarOpen(true);g().setRightSidebarTab('checks');await zz(6000);return 1`, { p: w.path, id: w.id }); log('checks panel while the distro runs ' + short(await panel())); await q.shot(`checks-running-${how.replace(/\W+/g, '-')}`)
      if (how === 'plain click') await js(`for(const f of [...g().openFiles].filter(f=>f.worktreeId===A.id))g().closeFile(f.id);await zz(1000);return 1`, { id: w.id }).catch(String)
      await openIt(R); await sleep(5000); await stop(how); await sleep(15000); if (up()) { log(`RESULT checks, ${how}: SETUP, the distro runs again before the click`); continue }
      const at = now(), c = await card('stw-a'), l = await follow(120000), p = await panel(); marks.push([how, at, now()]); await q.shot(`checks-stopped-${how.replace(/\W+/g, '-')}`); log(`RESULT checks, ${how} (${c}), 120 s: distro ${l.some(([, u]) => u) ? 'STARTED' : 'stayed stopped'} ${short(l)}; ${short(p)}`)
    }
  },
  /** the worktree in the distro only. far: made by Git for Windows. guest: made by the distro's Git, and the project runs in the distro */
  async far() { await cases.removal([['stw-b', 'the worktree is in the distro, made by Git for Windows']]); log('RESULT far, what Orca said: ' + short(appLog().split('\n').filter((l) => /worktrees:remove|submodule/.test(l)).slice(0, 4).map((l) => l.slice(0, 420)))) },
  async guest() { log('worktrees ' + short(await js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`))); await cases.removal([['stw-b', "the worktree is in the distro, made by the distro's Git, the project runs in the distro"]]); log('RESULT guest, what Orca said: ' + short(appLog().split('\n').filter((l) => /worktrees:remove|submodule/.test(l)).slice(0, 4).map((l) => l.slice(0, 420)))) },
  async removal(list = [['stw-b', 'the worktree itself is in the distro'], ['stw-c', 'the worktree is on C:, another one of the project is in the distro']]) {
    for (const [n, other] of list) {
      q.hold('qarun'); const far = n === 'stw-b', path = far ? U(n) : `${B}\\${n}`; await openIt(R); await sleep(3000); const id = (await listed(n))?.[0]?.[1]; if (!id) { log(`RESULT removal, ${other}: SETUP, not listed`); continue }
      const left = () => far ? inside(`ls -d /home/u/${n} /home/u/.orca-trash* 2>/dev/null; find /home/u/${n} -type f 2>/dev/null | wc -l`).replace(/\s+/g, ' ') : `${existsSync(path)}`, ask = menu(id, '/^(Delete|Remove)(?! with)/').then((x) => log('menu said ' + short(x))).catch((e) => log('menu ended with ' + e.message)); const t0 = Date.now(); let r = []; while (Date.now() - t0 < 60000 && !r.length) { r = record(); await sleep(30) }
      const killed = await q.killApp().catch(String); log(`record ${Date.now() - t0} ms after the menu was opened ${short(r)}; Orca ended at once ${String(killed).slice(0, 50)}`); await Promise.race([ask, sleep(20000)]); await sleep(3000); const rest = record(), half = left(); if (!rest.length) { log(`RESULT removal, ${other}: SETUP, no unfinished removal was left (${half})`); await step('start app', () => q.startApp(tag, OFF)); await sleep(12000); continue }
      log(`unfinished removal ${short(rest)}, on disk ${half}, Git's record ${existsSync(join(R, '.git', 'worktrees', n))}`); await stop('removal'); await sleep(5000); const at = now(), w = follow(150000); await step('start app, distro stopped', () => q.startApp(tag, OFF)); const l = await w; marks.push([`removal ${n}`, at, now()]); await q.shot(`removal-${n}-stopped`)
      log(`RESULT removal, ${other}, Orca started with the distro stopped, 150 s: distro ${l.some(([, u]) => u) ? 'STARTED' : 'stayed stopped'} ${short(l)}; removal still waiting ${short(record())}; row ${short(await listed(n))}`); const s0 = Date.now(); q.hold('qarun'); let done = null; while (Date.now() - s0 < 180000 && done === null) { if (!record().length && !existsSync(path)) done = Date.now() - s0; await sleep(1000) } await sleep(5000); await q.shot(`removal-${n}-done`)
      log(`RESULT removal, ${other}, distro started again: ${done === null ? 'NOT finished in 180 s' : `finished after ${done} ms`}; record ${short(record())}, on disk ${left()}, Git's record ${existsSync(join(R, '.git', 'worktrees', n))}, row ${short(await listed(n))}, branch ${git(R, 'branch', '--list', n) || 'gone'}; the other worktree in the distro still there ${existsSync(U('stw-a'))}`)
    }
  }
}
export async function run(...names) {
  app(); let rec = null; const guest = names.includes('guest')
  try {
    mkdirSync(R, { recursive: true }); q.hold('qarun'); log(sh('git', ['config', '--global', '--add', 'safe.directory', '*'])); log(git(R, 'init', '-q', '-b', 'main')); writeFileSync(join(R, 'a.txt'), 'base\n'); writeFileSync(join(R, '.gitignore'), 'bulk/\n'); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'base')
    for (const [n, p] of [['stw-a', U('stw-a')], ['stw-b', U('stw-b')], ['stw-c', `${B}\\stw-c`]]) log(`add ${n}: ` + (guest && n === 'stw-b' ? inside(`git -C /mnt/c/qastw/repo worktree add -b ${n} /home/u/${n} 2>&1`) : guest && n === 'stw-a' ? 'left out' : git(R, 'worktree', 'add', '-b', n, p))); log('files that Git ignores ' + inside('mkdir -p ~/stw-b/bulk && cd ~/stw-b/bulk && seq 1 40000 | split -l 1 -a 5 && ls | wc -l'))
    mkdirSync(`${B}\\stw-c\\bulk`); for (let i = 0; i < 15000; i++) writeFileSync(`${B}\\stw-c\\bulk\\f${i}`, String(i))
    await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('show other worktrees', () => js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'},localWindowsRuntimeDefault:A.r});await zz(1500);return 1`, { r: guest ? { kind: 'wsl', distro: 'qarun' } : { kind: 'windows-host' } })); await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return r?.path`, { p: R })); await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); rec = recorder('starts-stw'); await step('start app', () => q.startApp(tag, OFF)); await sleep(15000)
    for (const n of names) try { log(`##### ${n}`); await cases[n]() } catch (e) { log(`CASE ${n} THREW ` + e.stack); await q.shot(`threw-${n}`).catch(() => '') }
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} if (rec) { await recordEnd(rec.dir, rec.stop, rec.from).catch((e) => log('trace ' + e.message)); for (const [n, a, b] of marks) log(`STARTS during "${n}" ${short(starts(rec, a, b), 4000)}`) } process.exit(0) }
}
