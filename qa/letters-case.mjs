// which distro Orca names for a letter, and whether it starts a stopped one; the same script runs on a build without the fix
import * as q from './lib.mjs'
const { step, log, guest, cmd, js, wsl } = q
const A = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop'
const names = (t) => step(`${t}: Orca's names`, () => js(`const t=Date.now();const r=await window.api.wslDriveProject.mappedDrives(['R','S']).catch(e=>String(e));return {ms:Date.now()-t,r}`))
const seen = (t) => log(`${t}: Windows says ${q.letter('R')}`)
const net = (to, how = 'no') => log(`net use R: ${to} /persistent:${how}: ` + cmd(`net use R: ${to} /persistent:${how}`))
const reset = () => log('reset: ' + q.dropLetter('R') + ' ' + q.dropLetter('S') + ' ' + cmd('reg delete HKCU\\Network\\R /f'))
const text = () => js(`return document.body.innerText.match(/[^\\n]*(is stopped|not running|Could not load)[^\\n]*/g)`)
async function start(t) { await step(`${t}: app start`, () => q.startApp('letters')); await step(`${t}: 45 s idle`, () => q.sleep(45000)); await names(t); for (const n of ['frf', 'fzf']) await step(`${t}: open ${n}`, () => js(`const r=g().repos.find(r=>r.path.endsWith('\\\\'+A.n));const w=(g().worktreesByRepo[r?.id]||[])[0];if(!w)return 'none '+g().repos.map(r=>r.path);g().setActiveWorktree(w.id);await zz(7000);return w.id`, { n })); await step(`${t}: shown`, text); await q.shot(t.replace(/\W+/g, '-')) }
const quit = (t) => step(`${t}: quit`, () => q.quitApp())
const stopped = (t) => step(`${t}: stop qastop, wait 20 s`, () => q.stopDistro('qastop'))
export async function run() {
  log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`); for (const d of ['qarun', 'qastop']) { guest(d, 'guest-content.sh', d, 'frf', 'fzf'); q.hold(d) }
  reset(); net(B); log(cmd(`subst S: ${B}\\home`)); seen('1 running')
  await step('1 app start', () => q.startApp('letters')); await step('settings', q.basics)
  for (const p of ['R:\\home\\u\\w4\\frf', 'S:\\u\\w4\\fzf']) await step('add ' + p, () => js(`const r=await g().addRepoPath(A.p,'folder');await zz(3000);return r?.path`, { p }))
  await names('1 running'); await quit('1')
  await stopped('2'); log('powershell.exe start with subst to a stopped distro: ' + await step('2 powershell', () => q.sh('powershell.exe', ['-NoProfile', '-Command', '1'], 60000)))
  await start('2 letters lead to stopped qastop'); await quit('2')
  reset(); q.hold('qastop'); net(A); log('plain delete: ' + cmd('net use R: /delete /y')); net(B); log(cmd(`subst S: ${B}\\home`)); seen('3 listed twice'); await stopped('3')
  await start('3 R listed twice, leads to stopped qastop'); await quit('3')
  reset(); q.hold('qastop'); log(cmd(`reg add HKCU\\Network\\R /v RemotePath /t REG_SZ /d ${A} /f`)); net(B); log(cmd(`subst S: ${B}\\home`)); seen('4 saved for qarun'); await stopped('4')
  await start('4 saved mapping names qarun, session one leads to stopped qastop')
  q.hold('qastop'); await step('5 qastop running: add as host', () => q.addHost('qastop'), 400)
  await step('5 move dialog lists', () => js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(2500);const b0=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions for qastop'));if(!b0)return 'NO BUTTON';b0.dispatchEvent(new PointerEvent('pointerdown',e0));b0.dispatchEvent(new PointerEvent('pointerup',e0));if(!document.querySelector('[role=menu]'))b0.click();await zz(900);const m=[...document.querySelectorAll('[role=menuitem]')].find(x=>/^Move projects/.test(x.innerText));if(!m)return pop();pd(m);await zz(8000);return pop()`), 1500)
  await q.shot('5-dialog'); await quit('5'); reset(); wsl('--terminate', 'qastop')
}
