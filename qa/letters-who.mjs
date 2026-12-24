// what starts a stopped distro that a letter leads to: Windows' own PowerShell start, or Orca?
import * as q from './lib.mjs'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const { step, log, cmd, js, wsl } = q
const A = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop'
const reset = () => { q.hold('qastop'); log('reset: ' + q.dropLetter('R') + ' ' + q.dropLetter('S') + ' ' + cmd('reg delete HKCU\\Network\\R /f').slice(0, 60)) }
const stop = () => step('stop qastop, wait 20 s', () => q.stopDistro('qastop'))
const R = (to = B) => log(`R: -> ${to}: ` + cmd(`net use R: ${to} /persistent:no`)), S = () => log('S: ' + cmd(`subst S: ${B}\\home`))
const home = () => step('leave on Home', () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>/projects.Home/.test(w.path));g().setActiveWorktree(w.id);await zz(6000);return w.path`))
const names = () => step("Orca's names", () => js(`return await window.api.wslDriveProject.mappedDrives(['R','S']).catch(e=>String(e))`))
const openIt = (n) => step(`open ${n}`, () => js(`const r=g().repos.find(r=>r.path.endsWith('\\\\'+A.n));g().setActiveWorktree(g().worktreesByRepo[r.id][0].id);await zz(9000);return document.body.innerText.match(/[^\\n]*(is stopped|not running|Could not load)[^\\n]*/g)`, { n }))
const quit = () => step('quit', () => q.quitApp())
export async function run({ projects = false } = {}) {
  log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`); q.hold('qarun')
  const f = join(q.out, 'processes.txt'); spawn('pwsh', ['-NoProfile', '-File', join(q.here, 'proctrace.ps1'), f], { stdio: 'ignore', windowsHide: true }).unref(); for (let i = 0; i < 40 && !existsSync(f + '.ready'); i++) await q.sleep(500); log('trace ready ' + existsSync(f + '.ready'))
  for (const [t, map] of [['R only', () => R()], ['S only', S]]) for (const sh of ['powershell.exe', 'pwsh.exe']) { reset(); map(); await stop(); await step(`no app, ${t}: ${sh} start`, () => q.sh(sh, ['-NoProfile', '-Command', '1'], 60000)); await step('no app: cmd.exe start', () => cmd('ver')) }
  if (projects) { reset(); R(); S(); await step('app start', () => q.startApp('letters')); await step('settings', q.basics); for (const p of ['R:\\home\\u\\w4\\frf', 'S:\\u\\w4\\fzf']) await step('add ' + p, () => js(`const r=await g().addRepoPath(A.p,'folder');await zz(3000);return r?.path`, { p })); await home(); await quit() }
  else { reset(); await step('app start', () => q.startApp('letters')); await home(); await quit() }
  for (const [t, map, n] of [['R only', () => R(), 'frf'], ['S only', S, 'fzf']]) { reset(); map(); await stop(); await step(`${t}: app start, Home open`, () => q.startApp('letters')); await step(`${t}: 45 s idle`, () => q.sleep(45000)); await names(); await openIt(n); await q.shot(t.replace(' ', '-') + '-opened'); await home(); await quit() }
  reset(); R(A); const c = spawn('ping', ['-n', '20', '127.0.0.1'], { cwd: 'R:\\', stdio: 'ignore', windowsHide: true }); await q.sleep(1500); log('delete while a program runs in R:\\ : ' + cmd('net use R: /delete /y')); R(B); log(q.letter('R')); c.kill(); await stop()
  await step('listed twice: app start, Home open', () => q.startApp('letters')); await step('45 s idle', () => q.sleep(45000)); await names(); await openIt('frf'); await home(); await quit()
  reset(); R(B); log(cmd(`reg add HKCU\\Network\\R /v RemotePath /t REG_SZ /d ${A} /f`)); log(q.letter('R')); await stop()
  await step('saved mapping names qarun: app start, Home open', () => q.startApp('letters')); await step('45 s idle', () => q.sleep(45000)); await names(); await openIt('frf'); await home(); await quit(); reset(); wsl('--terminate', 'qastop')
  log('processes\n' + (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((l) => /powershell|pwsh|wsl\.exe|wslhost|cmd\.exe/i.test(l)).slice(0, 400).join('\n') : 'no trace'))
  process.exit(0)
}
