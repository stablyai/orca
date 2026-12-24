// which host's "Move projects" list shows a project on R:, and whether a stopped distro behind R: stays stopped
import * as q from './lib.mjs'
import { spawn } from 'node:child_process'
const { step, log, cmd, js } = q
const A = '\\\\wsl.localhost\\qarun', B = '\\\\wsl.localhost\\qastop'
const net = (to) => log(`R: -> ${to}: ` + cmd(`net use R: ${to} /persistent:no`))
const reset = () => log('reset: ' + q.dropLetter('R') + ' ' + q.dropLetter('S') + ' ' + cmd('reg delete HKCU\\Network\\R /f').slice(0, 50))
const dialog = (d) => step(`Move projects for ${d}`, () => js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(2500);const b0=[...document.querySelectorAll('button')].find(b=>(b.getAttribute('aria-label')||'').startsWith('More actions for '+A.d));if(!b0)return 'NO BUTTON';b0.dispatchEvent(new PointerEvent('pointerdown',e0));b0.dispatchEvent(new PointerEvent('pointerup',e0));if(!document.querySelector('[role=menu]'))b0.click();await zz(900);const m=[...document.querySelectorAll('[role=menuitem]')].find(x=>/^Move projects/.test(x.innerText));if(!m)return pop();pd(m);await zz(8000);const t=[...document.querySelectorAll('[role=dialog]')].map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(400,1500));return t`, { d }), 1500)
const close = async () => { await q.esc(); await q.sleep(800); await q.leaveSettings() }
const home = () => step('leave on Home', () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>/projects.Home/.test(w.path));g().setActiveWorktree(w.id);await zz(5000);return w.path`))
const twice = async () => { net(A); const c = spawn('ping', ['-n', '15', '127.0.0.1'], { cwd: 'R:\\', stdio: 'ignore', windowsHide: true }); await q.sleep(1500); log('delete in use: ' + cmd('net use R: /delete /y').slice(0, 60)); net(B); c.kill() }
const saved = () => { net(B); log(cmd(`reg add HKCU\\Network\\R /v RemotePath /t REG_SZ /d ${A} /f`)) }
export async function run() {
  log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`)
  for (const [t, map] of [['listed twice, qarun first', twice], ['saved mapping names qarun', saved], ['listed once', () => net(B)]]) {
    log(`== ${t}`); reset(); q.hold('qarun'); q.hold('qastop'); await map(); log(q.letter('R'))
    await step('app start', () => q.startApp('letters')); await home()
    for (const d of ['qarun', 'qastop']) await step(`host ${d}`, () => q.addHost(d), 300)
    await step("Orca's names", () => js(`return await window.api.wslDriveProject.mappedDrives(['R','S']).catch(e=>String(e))`))
    for (const d of ['qastop', 'qarun']) { await dialog(d); await q.shot(`${t.replace(/\W+/g, '-')}-${d}`); await close() }
    await home(); await step('quit', () => q.quitApp())
    for (let i = 0; i < 3; i++) { await step('stop qastop, wait 20 s', () => q.stopDistro('qastop')); if (!q.running().includes('qastop')) break }
    await step('stopped: app start', () => q.startApp('letters')); await step('stopped: 45 s idle', () => q.sleep(45000))
    await step('stopped: open frf', () => js(`const r=g().repos.find(r=>/frf$/.test(r.path));if(!r)return 'none';g().setActiveWorktree(g().worktreesByRepo[r.id][0].id);await zz(9000);return document.body.innerText.slice(-500)`), 700); await q.shot(`${t.replace(/\W+/g, '-')}-stopped-frf`)
    await home(); await step('quit', () => q.quitApp())
  }
  reset(); process.exit(0)
}
