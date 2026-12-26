// Does listing the worktrees of a C:\ project start a stopped distro, when one of its worktrees lies in that distro? No agent, no WSL host, no WSL project
import { appendFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { recorder } from './bridge-drop.mjs'
import { recordEnd } from './settle.mjs'
const { step, log, js, sleep, sh } = q, OFF = { ORCA_WSL_MOVE_AUTO: '0' }, short = (x, n = 900) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun')
const R = 'C:\\qalist\\repo', WT = '\\\\wsl.localhost\\qarun\\home\\u\\qa-wt', git = (...a) => sh('git', ['-C', R, ...a], 60000).trim()
async function watch(name, ms) { const t = Date.now(), seen = []; let was = null; while (Date.now() - t < ms) { const u = up(); if (u !== was) { seen.push([Date.now() - t, u]); was = u } await sleep(1000) } log(`RESULT ${name}: ${seen.some(([, u]) => u) ? 'DISTRO STARTED' : 'distro stayed stopped'} in ${ms / 1000} s, [ms, running] ${short(seen)}`) }
const listed = async (t) => log(`LISTED ${t}: ` + short(await js(`return {worktrees:Object.values(g().worktreesByRepo).flat().map(w=>w.path),sidebar:[...document.querySelectorAll('[data-worktree-id]')].filter(e=>e.offsetParent).map(e=>e.dataset.worktreeId.replace(/^.*?::/,'')+' | '+e.innerText.replace(/\\n+/g,' | ').slice(0,60)),runtime:(g().projects||[]).map(p=>p.localWindowsRuntimePreference??null),hosts:(await window.api.runtimeEnvironments.wslHosts?.getStatuses?.()??[]).map(x=>[x.distro,x.state])}`).catch(String)))
async function stopped(t) { for (let k = 0; k < 4 && up(); k++) await step(`${t}: stop the distro`, () => q.stopDistro('qarun')); if (up()) throw new Error('SETUP: the distro does not stay stopped') }
async function rounds(name, tag) {
  const rec = recorder(`starts-${name}`); try {
    q.hold('qarun'); await step(`${name}: start app`, () => q.startApp(tag, OFF)); await sleep(15000); log('open ' + short(await openIt(R))); await sleep(8000); await listed(`${name}, distro running`)
    for (let k = 0; k < 2; k++) { sh('wsl.exe', ['--terminate', 'qarun']); await sleep(1000); if (!up()) break } log(`${name}: terminated, running ${up()}`); const w = watch(`${name} B, Orca open, nothing clicked`, 360000); await sleep(60000); await listed(`${name} B after 1 min`); await w; await listed(`${name} B at the end`); await q.shot(`${name}-B`)
    await step(`${name}: quit`, () => q.quitApp()); await q.killApp().catch(() => ''); await stopped(name); await sleep(5000); const c = watch(`${name} C, Orca started with the distro stopped`, 130000); await step(`${name}: start app again`, () => q.startApp(tag, OFF)); await c; await listed(`${name} C at the end`); await q.shot(`${name}-C`); await step(`${name}: quit`, () => q.quitApp()); await q.killApp().catch(() => '')
  } finally { await recordEnd(rec.dir, rec.stop, rec.from); const f = join(rec.dir, 'process-starts-wsl.txt'); if (existsSync(f)) log(`STARTS ${name}\n` + readFileSync(f, 'utf8').split('\n').map((l) => l.slice(0, 330)).slice(0, 80).join('\n')) }
}
export async function run() {
  app(); const tag = 'list'; try {
    mkdirSync(R, { recursive: true }); q.hold('qarun'); log(sh('git', ['config', '--global', '--add', 'safe.directory', '*'])); log(git('init', '-q', '-b', 'main')); appendFileSync(join(R, 'a.txt'), 'base\n'); git('add', '-A'); log(git('-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-qm', 'base'))
    log('worktree add ' + git('worktree', 'add', '-b', 'qa-wt', WT)); const g = readFileSync(join(R, '.git', 'worktrees', 'qa-wt', 'gitdir'), 'utf8').trim(); log('gitdir ' + g); if (!/wsl\.localhost/.test(g)) throw new Error('SETUP: the record does not hold the wsl.localhost path')
    await stopped('A'); await sleep(5000); log(`A: running before ${up()}`); const t = Date.now(); log('git worktree list: ' + git('worktree', 'list')); log(`RESULT A, plain git worktree list: distro runs afterwards ${up()}, after ${Date.now() - t} ms`)
    q.hold('qarun'); await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await step('show other worktrees', () => js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'},localWindowsRuntimeDefault:{kind:'windows-host'}});await zz(1500);return [g().settings.worktreeVisibilityDefaults,g().settings.localWindowsRuntimeDefault]`)); await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return r?.path`, { p: R })); await listed('after adding'); await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
    await rounds('worktree', tag); q.hold('qarun'); log('worktree remove ' + git('worktree', 'remove', '--force', WT) + ' | left: ' + git('worktree', 'list')); await rounds('control', tag)
  } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} process.exit(0) }
}
