// #87296: a C: project opened through \\wsl.localhost\..\mnt\c that can't open at its drive path (a worktree of it is inside the distro) keeps the projects online after the refusal and after a restart, until it is removed
import { spawnSync } from 'node:child_process'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { cases, verdict } from './mv.mjs'
import { newTerminal } from './new-tab.mjs'
import { presence } from './released.mjs'
import { useSharePaths } from './saved-paths.mjs'
import { online, saved } from './setup-hold.mjs'
import { use } from './settle.mjs'
import { OFF, OFFLINE, again, follow, shown } from './no-node.mjs'
const { log, js, sleep, step } = q, D = 'qarun', B = 'qastop', J = (x, n = 2500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), runs = (d) => q.running().split(',').includes(d)
const inside = (d, c) => { const r = spawnSync('wsl.exe', ['-d', d, '-u', 'u', '--cd', '/', '--exec', 'bash', '-s'], { input: c + '\n', encoding: 'utf8', timeout: 90000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const dialog = () => js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].filter(e=>e.getClientRects().length).map(e=>[e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,1500),[...e.querySelectorAll('button')].filter(b=>b.getClientRects().length).map(b=>b.innerText.trim()||b.getAttribute('aria-label'))])`)
const paths = () => js(`return g().repos.map(r=>r.path)`), stay = async (d) => { for (let i = 0; i < 4 && (i === 0 || runs(d)); i++) log(`stop ${d}: ${await q.stopDistro(d)}`); if (runs(d)) throw new Error(`SETUP: ${d} does not stay stopped`) }
const enter = async () => { const W = await q.win(); for (const type of ['keyDown', 'keyUp']) await W.send('Input.dispatchKeyEvent', { type, ...(type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}), key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); W.close() }
async function terminalIn(t, path, want) {
  const o = await openIt(path), made = await newTerminal(t); await sleep(7000); const f = `/tmp/qa-dh-${Date.now().toString(36)}`; let got = ''
  for (let i = 0; i < 2 && !got; i++) { await q.click(q.rect(`[...document.querySelectorAll('.xterm')].find(e=>e.offsetParent)`)).catch(String); await sleep(500); await q.type(`pwd > ${f}`); await enter(); await sleep(3000); got = inside(D, `cat ${f} 2>/dev/null`) }
  verdict(`${t}: a new terminal in the project works`, o?.id && made ? got === want : null, { opened: o?.id ?? o, made, got, want }) }
/** quits, starts again offline-forced and writes down every change of the offline marks from the first answer of the window on */
async function restart(t, tag, ms) {
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(3000); const seen = []; let go = true, answered = 0; const s0 = Date.now()
  const watch = (async () => { while (go) { const v = await js(`return {flag:g().wslBridgeOffline??null,marks:[...document.querySelectorAll('[data-repo-wsl-bridge-offline],[data-wsl-bridge-offline-strip]')].filter(e=>e.getClientRects().length).length}`).catch(() => null); if (v && typeof v === 'object') { answered++; const k = J(v); if (seen.at(-1)?.[1] !== k) seen.push([Math.round((Date.now() - s0) / 100) / 10, k]) } await sleep(250) } })()
  await step(t, () => q.startApp(tag, OFFLINE)); log('user there ' + J(await presence(true))); await sleep(ms); go = false; await watch; const x = await shown(); await q.shot(t.replace(/\W+/g, '-')); log(`${t}: ${answered} looks, changes ${J(seen)}; ${J(x)}; saved ${saved(tag)}; running ${q.running()}; projects ${J(await paths())}`); return { x, seen, answered } }
async function refused() {
  const w = 'dh' + Date.now().toString(36).slice(-4), tag = w, C = 'C:\\qarekey\\u-hold', A = '\\\\wsl.localhost\\qarun\\mnt\\c\\qarekey\\u-hold', P = `\\\\wsl.localhost\\${B}\\home\\u\\${w}\\cw`
  use(q.root); q.hold(D); q.hold(B); log(q.sh('git', ['--version'])); log(inside(D, `set -e; mkdir -p /mnt/c/qarekey/u-hold; cd /mnt/c/qarekey/u-hold; git init -q -b main; echo base > a.txt; git add -A; git -c user.name=qa -c user.email=qa@example.invalid commit -qm base; git worktree add -q -b side /home/u/${w}-wt; git worktree list; cat .git/worktrees/*/gitdir`)); log(q.guest(B, 'guest-811.sh', w, 'unused' + w, '', ''))
  await step('start app', () => q.startApp(tag, OFF)); await step('settings', q.basics); await js(`await g().updateSettings({experimentalWslHosts:true});await zz(1500);return 1`)
  for (const [p, d] of [[C, D], [P, null]]) log(`added ${p}: ` + J(await js(`const r=await g().addRepoPath(A.p,'git');await zz(3000);if(!r)return null;if(A.d)await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:A.d}});await zz(1000);return r.path`, { p, d })))
  // an elevated Orca may not add \\wsl.localhost\..\mnt\c itself, so the saved path is rewritten to that form
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); await sleep(2000); log('paths rewritten ' + useSharePaths(q.stateFiles(tag), log)); await stay(B); q.hold(D)
  const one = await restart('start, projects offline', tag, 15000), list = await paths(), low = (x) => x.replaceAll('/', '\\').toLowerCase(); if (![A, P].every((p) => list.some((x) => low(x) === low(p)))) throw new Error('SETUP: projects ' + J(list)); await openIt(A); await sleep(5000); const x = await shown(); await q.shot('drive-hold-strip')
  verdict('start: the drive project is offline and its strip names the way back', x.flag === true && x.strip?.length ? /turn off WSL hosts in Settings, then restart Orca/.test(x.strip.join()) : null, x); if (x.flag !== true) return
  const born = () => js('return performance.timeOrigin'), b = await born(), o = await q.click(q.rect(`[...document.querySelectorAll('[data-wsl-bridge-offline-strip] button')].find(e=>e.getClientRects().length&&/^Open at C:/i.test(e.innerText.trim())&&!e.disabled)`)).catch(String); await sleep(2500); log(`Open at the drive path ${o}, dialog ${J(await dialog())}`); await q.shot('drive-hold-dialog')
  const c = await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(e=>/^Restart and convert$/.test(e.innerText.trim())&&!e.disabled)`)).catch(String); log('Restart and convert ' + c); if (!/clicked/.test(c)) throw new Error('SETUP: Restart and convert not clicked')
  const f = await follow('refused, back online', tag, 60000, (y) => online({ ...y })), d = await dialog(), same = await born().catch(() => null) === b, y = await shown(); await q.shot('drive-hold-refused'); log(`dialog ${J(d)}; saved ${saved(tag)}; running ${q.running()}`)
  verdict('the conversion is refused for the worktree inside the distro, no restart', same && d.length > 0 && /worktree/i.test(d[0][0]) && !d[0][1].includes('Restart and convert'), { same, d }); verdict('both projects are online again within seconds', f.hit !== null && f.hit < 30 && online(y), { after: f.hit, flag: y.flag, marks: y.offline, strip: y.strip }); verdict('the dialog says that Orca opens it through WSL again for now', /Orca opens this project through WSL again for now\./.test(d[0]?.[0] ?? ''), d); verdict('the failure is saved for this drive project', /"drive:qarun":\{[^}]*"reason":"drive_not_convertible"/.test(saved(tag)), saved(tag)); verdict('the stopped second distro was not started', !runs(B), q.running())
  log('Cancel ' + await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(e=>/^Cancel$/.test(e.innerText.trim()))`)).catch(String)); await sleep(1500); if (f.hit === null) { log('still offline, the rest is not run'); return }
  await terminalIn('after the refusal', A, '/mnt/c/qarekey/u-hold')
  const two = await restart('restart, override still on', tag, 60000); verdict('restarted: online from the start and for a minute', two.answered < 20 ? null : online(two.x) && !two.seen.some(([, k]) => /"flag":true|"marks":[1-9]/.test(k)), two); await terminalIn('restarted', A, '/mnt/c/qarekey/u-hold'); verdict('restarted: the stopped second distro was not started', !runs(B), q.running())
  log('removed ' + J(await q.removeProject('u-hold'))); await sleep(4000); const three = await restart('restart without the drive project', tag, 30000), left = await paths(); verdict('drive project removed and restarted: the other project is offline again', left.length === 1 && low(left[0]) === low(P) ? three.x.flag === true && three.x.offline > 0 : null, { left, flag: three.x.flag, marks: three.x.offline, saved: saved(tag) }) }
export async function run() { app(); await cases(['drive project that can\'t be converted', refused]) }
