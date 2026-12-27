// each new WSL terminal opens in its project: a C: project with a space in its path, a C: worktree of it, a project inside the distro. The folder is asked from the shell itself, the screen is read before anything is typed
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { use } from './settle.mjs'
import { cases, verdict } from './mv.mjs'
import { newTerminal } from './new-tab.mjs'
const { log, js, sleep, step } = q, D = 'qarun', J = (x, n = 3000) => String(JSON.stringify(x)).slice(0, n)
const inside = (s) => { const r = spawnSync('wsl.exe', ['-d', D, '-u', 'u', '--cd', '/', '--exec', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const G = (d, ...a) => q.sh('git', ['-c', 'safe.directory=*', '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', '-C', d, ...a])
const screen = () => js(`const e=[...document.querySelectorAll('.xterm')].find(e=>e.offsetParent);return e?e.innerText.replace(/\\u00a0/g,' ').split('\\n').map(x=>x.trimEnd()).filter(Boolean):null`)
const prompt = async (ms = 45000) => { let l = null; for (const t = Date.now(); Date.now() - t < ms; await sleep(700)) { l = await screen(); if (/\$$/.test((l?.at(-1) ?? '').trim())) break } return l }
const enter = async () => { const W = await q.win(); for (const type of ['keyDown', 'keyUp']) await W.send('Input.dispatchKeyEvent', { type, ...(type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}), key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); W.close() }
const BAD = /cd:|no such file|not found|cannot|can't|denied|syntax|substitution|unexpected|error|orca_/i
async function folders() {
  const w = 'p' + Date.now().toString(36).slice(-4), C = `C:\\pf${w}\\my app`, S = `C:\\pf${w}\\my side`, I = `/home/u/${w}/repo`, unc = `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\repo`
  use(q.root); q.hold(D); await sleep(3000); mkdirSync(C, { recursive: true }); writeFileSync(join(C, 'a.txt'), 'base\n'); log(J([G(C, 'init', '-q', '-b', 'main'), G(C, 'add', '-A'), G(C, 'commit', '-qm', 'base'), G(C, 'worktree', 'add', '-b', 'side', S)]))
  log(inside(`mkdir -p ${I} && cd ${I} && git init -q -b main && echo base > a.txt && git add -A && git -c user.name=qa -c user.email=qa@example.invalid commit -qm base; pwd; findmnt -no FSTYPE,TARGET /mnt/c`))
  await step('start app', () => q.startApp('pf', { ORCA_WSL_MOVE_AUTO: '0', ORCA_QA_WSL_BRIDGE_OFFLINE: 'off' })); await step('settings', q.basics); await js(`await g().updateSettings({worktreeVisibilityDefaults:{external:'show'}});await zz(1500);return 1`)
  const add = (p, d) => js(`const r=await g().addRepoPath(A.p,'git');await zz(1500);if(A.d){const p=(g().projects||[]).find(p=>p.sourceRepoIds?.includes(r.id));await g().updateProject(p.id,{localWindowsRuntimePreference:{kind:'wsl',distro:A.d}})}await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1500);await g().fetchWorktrees(r.id).catch(()=>{});await zz(4000);return (g().worktreesByRepo[r.id]||[]).map(w=>[w.id,w.path])`, { p, d })
  const l = [...await add(C, D), ...await add(unc, null)]; log('listed ' + J(l)); const flat = (p) => p.replace(/\\/g, '/').toLowerCase()
  let n = 0; for (const [t, path, want] of [['C: project with a space', C, q.wp(C)], ['C: worktree', S, q.wp(S)], ['project inside the distro', unc, I]]) {
    const id = l.find(([, p]) => flat(p) === flat(path))?.[0]; if (!id) { verdict(t, null, 'not listed'); continue }
    await js(`g().setActiveView('terminal');g().setActiveWorktree(A.id);await zz(7000);return 1`, { id }); const first = await prompt(), made = await newTerminal(t), text = await prompt(); await q.shot(t.replace(/\W+/g, '-')); log(`REPORT ${t}: first terminal ${J(first)}; new terminal ${J(text)}`)
    if (!made || !text) { verdict(`${t}: a new terminal`, null, { made, text }); continue }
    const f = `/tmp/pf-${w}-${++n}`; let got = ''; for (let i = 0; i < 2 && !got; i++) { await q.click(q.rect(`[...document.querySelectorAll('.xterm')].find(e=>e.offsetParent)`)); await sleep(500); await q.type(`pwd > ${f}; pwd -P >> ${f}; tty >> ${f}`); await enter(); await sleep(3000); got = inside(`cat ${f} 2>/dev/null`) } log(`REPORT ${t}: the shell answers ${J(got)}, screen ${J(await screen())}`)
    verdict(`${t}: the new terminal is in the project`, got ? got.split('\n')[0].trim() === want : null, { want, got }); const bad = [...(first ?? []), ...text].filter((x) => BAD.test(x)); verdict(`${t}: no error line in the terminal`, !bad.length, bad)
  }
}
export async function run() { app(); await cases(['folders', folders]) }
