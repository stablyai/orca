// first start of a new release on a profile of v1.4.323 whose project was already moved to the WSL host: does the host connect without a restart, and after how long. Nothing is clicked before the host is ready
import { spawn, spawnSync } from 'node:child_process'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { answers, terminal } from './bridge-drop.mjs'
import { NEW, OLD, use } from './from-323.mjs'
import { endNormally } from './history.mjs'
import { serverLogs } from './host-state.mjs'
import { openDialog, start as pressMove, verdict as judged } from './mv.mjs'
import { watch } from './settle.mjs'
const { step, log, js, sleep } = q, TAG = 'mvu', W = 'mvu1', D = 'qarun', off = { ORCA_WSL_MOVE_AUTO: '0' }, P = `\\\\wsl.localhost\\${D}\\home\\u\\${W}\\cw`, L = `/home/u/${W}/cw`
const J = (x, n = 1500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), up = () => q.running().split(',').includes(D)
const root = (s) => { const r = spawnSync('wsl.exe', ['-d', D, '-u', 'root', '--cd', '/', '--exec', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: 60000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const verdicts = [], verdict = (n, ok, why) => { judged(n, ok, why); verdicts.push(`${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${n}`) }
/** the server's folders with their times, and its processes. Only while the distro runs */
const server = (t) => log(`SERVER ${t}\n` + (up() ? root(`date -u +%T; find /home/u/.orca-remote /home/u/.orca -maxdepth 3 -not -name '*.sock' -printf '%TT %y %s %p\\n' 2>/dev/null | cut -c1-8,19-190 | sort | tail -45; echo; ps -eo pid,lstart,args | grep -iE 'orca' | grep -v grep | cut -c1-230 | head -14`) : 'distro stopped, not asked'))
/** inside the distro: one line whenever its Orca processes or server folders change */
const recorder = () => { spawn('wsl.exe', ['-d', D, '-u', 'root', '--cd', '/', '--exec', 'bash', '-c', `last=; while :; do n=$( (ps -eo pid,args | grep -iE 'orca' | grep -v 'qa-rec\\|grep' | cut -c1-150; ls -d /home/u/.orca-remote/* /home/u/.orca-remote/*/* 2>/dev/null) ); [ "$n" != "$last" ] && { echo "== $(date -u +%T.%3N)"; diff <(echo "$last") <(echo "$n") | grep '^[<>]' | head -24; } >> /tmp/qa-rec; last=$n; sleep 0.5; done`], { detached: true, stdio: 'ignore', windowsHide: true }).unref() }
/** read only: the window's own state and what it shows */
const seen = () => js(`const id=g().activeWorktreeId,vis=e=>e.getClientRects().length,right=[...document.querySelectorAll('*')].filter(e=>vis(e)&&!e.children.length&&e.getBoundingClientRect().x>innerWidth*0.6).map(e=>(e.textContent||'').trim());return {born:Math.round(performance.timeOrigin),active:(id||'').replace(/^.*?::/,''),hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(({environmentId,...x})=>x),files:right.includes('a.txt')&&right.includes('b.txt'),git:(g().gitStatusByWorktree?.[id]||[]).map(x=>x.path),offline:g().wslBridgeOffline??null,says:[...new Set(document.body.innerText.split('\\n').map(x=>x.trim()).filter(x=>/isn.t running|is stopped|not running|onnecting|pdating|nstalling|Could not|couldn.t|Unable|Start qarun|Disconnected|unavailable|Retry/i.test(x)))].slice(0,10),term:[...document.querySelectorAll('.xterm')].filter(vis).map(e=>e.innerText.trim().slice(-90))}`)
const ready = (s) => !!s?.hosts?.some((h) => h.distro === D && h.state === 'ready')
/** follows from t0; ends when the host is ready with files and Git and the terminal has answered, or after ms */
async function follow(t, t0, ms, { type = true } = {}) {
  const at = {}, s = () => Math.round((Date.now() - t0) / 100) / 10; let last = '', tried = false, shot15 = false
  while (Date.now() - t0 < ms) {
    let x = null; try { x = await Promise.race([seen(), sleep(5000).then(() => null)]) } catch {}
    if (x && typeof x === 'object') {
      at.window ??= s(); if (ready(x)) at.ready ??= s(); if (x.files) at.files ??= s(); if (x.git.length) at.git ??= s(); const { term, ...rest } = x, now = J(rest, 2200); if (now !== last) { last = now; log(`${t} +${s()} s: ${now}`) }
      if (!shot15 && s() >= 15) { shot15 = true; log(`${t}: at 15 s ready ${ready(x)}, files ${x.files}, git ${J(x.git)}, terminal ${J(term)}`); await q.shot(`${t}-15s`.replace(/\W+/g, '-')).catch(() => '') }
      if (type && !tried && at.ready !== undefined && ((at.files !== undefined && at.git !== undefined) || s() - at.ready > 60)) { tried = true; const from = s(), a = await answers().catch(String); log(`${t}: typing from ${from} s to ${s()} s: ${J(a)}`); if (a && !/ERR|Error/.test(String(a))) at.keys = s() }
      if (at.ready !== undefined && at.files !== undefined && at.git !== undefined && (!type || tried)) break }
    await sleep(700) }
  await q.shot(`${t}-end`.replace(/\W+/g, '-')).catch(() => ''); log(`TIMES ${t}: ${J(at)}`); return at }
/** starts the app and follows it from the moment its process is started */
async function open(t, build, env, ms, opts) { use(build); const t0 = Date.now(), f = sleep(2500).then(() => follow(t, t0, ms, opts)); log(`${t}: ` + await q.startApp(TAG, env)); return f }
const judge = (t, at) => { verdict(`${t}: the host connects without a restart`, at.ready !== undefined, at); verdict(`${t}: files, Git status and terminal work`, at.files !== undefined && at.git !== undefined && at.keys !== undefined, at) }
async function afterwards(t) { const o = await openIt(L).catch(String); log(`${t}: a.txt tab ` + await q.click(q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&/^a\\.txt/.test(e.innerText.trim()))`))); await sleep(5000); const e = await js(`return [...document.querySelectorAll('.monaco-editor .view-lines')].filter(e=>e.offsetParent).map(e=>e.innerText).join('|')||document.body.innerText.match(/Unable to load[^]{0,200}/)?.[0]`); await q.shot(`${t}-file`.replace(/\W+/g, '-')); verdict(`${t}: the open file shows its content`, /base.cw/.test(String(e)), [o?.id ? 'listed' : o, e]); server(`${t}, at the end`); serverLogs(t.replace(/\W+/g, '-')); log(`RECORDER ${t}\n` + root('cat /tmp/qa-rec 2>/dev/null | tail -c 14000')) }
/** v1.4.323: a project opened from Windows, moved to the host by the user or by Orca, then open with a terminal, a file tab and the Explorer; closed by a normal quit */
async function make(auto) {
  q.hold(D); log(q.guest(D, 'guest-811.sh', W, 'unused' + W, '', '')); log(root(`cd /home/u/${W}/cw && echo two > b.txt && chown u: b.txt && su u -c 'git add b.txt; git -c user.name=qa -c user.email=qa@example.invalid commit -qm b' && echo changed >> b.txt; su u -c 'git status -s'`))
  use(OLD); await step('v1.4.323', () => q.startApp(TAG, off)); await step('settings', q.basics); await js(`await g().updateSettings({experimentalWslHosts:true,worktreeVisibilityDefaults:{external:'show'}});await zz(1500);return 1`); const a = await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return r&&g().worktreesByRepo[r.id].map(w=>w.path)`, { p: P })); if (!Array.isArray(a)) throw new Error('SETUP: not added'); await openIt(P); let moved = false
  if (auto) { await endNormally(); await q.killApp().catch(() => ''); await sleep(3000); await step('v1.4.323 with its own moves on', () => q.startApp(TAG, { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' })); moved = await watch(TAG, W, 900000, (m) => m, true); log('Orca moved it by itself ' + moved) }
  if (!moved) { log('add host ' + J(await q.addHost(D))); const d = await openDialog(); if (!d) throw new Error('SETUP: no Move dialog in v1.4.323'); log('moved by hand ' + J(await pressMove())); await sleep(4000); await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button')].find(b=>/^(Done|Close)$/.test(b.innerText.trim()))`)).catch(() => '') }
  await q.leaveSettings().catch(() => ''); await sleep(6000); const o = await openIt(L); if (!o?.id) { await q.shot('setup-not-moved'); throw new Error('SETUP: the project is not on the host') }
  await js(`await g().openFile({filePath:A.L+'/a.txt',relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'},{preview:false});await zz(3000);g().setRightSidebarOpen(true);g().setRightSidebarTab('explorer');await zz(3000);return 1`, { id: o.id, L }); await terminal(); if (!await answers()) throw new Error('SETUP: the terminal does not answer in v1.4.323'); await sleep(8000); const s = await seen(); log('v1.4.323 on the host ' + J(s, 2500)); await q.shot('v323-moved'); if (!ready(s) || !s.files || !s.git.length) throw new Error('SETUP: files or Git not there in v1.4.323'); server('v1.4.323, before its quit'); await close() }
async function close() { await endNormally(); await q.killApp().catch(() => ''); await sleep(5000) }
const modes = {
  async run() { recorder(); await sleep(1000); server('before the update'); const t = 'update, distro running', at = await open(t, NEW, {}, 300000); judge(t, at); await afterwards(t); await sleep(45000); server('45 s later'); await close(); const t2 = 'second start of the new build', b = await open(t2, NEW, {}, 300000); judge(t2, b); await afterwards(t2) },
  // the published installers: the first start of the new version with the app's way to the internet closed, opened again later
  async blocked() { recorder(); use(NEW); const { block, reach, traffic, seenNow } = globalThis.PK; block(true); const t = 'update without internet', at = await open(t, NEW, {}, 180000); judge(t, at); log('reaches GitHub while blocked: ' + J(await reach())); await afterwards(t); await sleep(30000); await seenNow('blocked, 30 s later'); block(false); log('reaches GitHub after the block: ' + J(await reach())); await sleep(150000); await seenNow('150 s after the network came back'); log('host ' + J(await seen(), 2500)); server('after the network came back'); await close(); traffic() },
  async published() { await modes.run(); await close(); globalThis.PK.traffic(); await globalThis.PK.comesBack('v1.4.324') },
  async stop() {
    for (let i = 0; i < 5 && up(); i++) await q.stopDistro(D); if (up()) throw new Error('SETUP: the distro does not stay stopped'); const t = 'update, distro stopped', a = open(t, NEW, {}, 120000, { type: false }); let ran = null; const t0 = Date.now(); let over = false; a.finally(() => { over = true }); while (!over) { if (up()) ran ??= Math.round((Date.now() - t0) / 1000); await sleep(1500) } const first = await a; verdict(`${t}: the distro stays off for 2 min, nothing clicked`, ran === null && first.ready === undefined, { ranAfter: ran, ...first }); if (ran !== null) return
    const c = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^Start( qarun)?$/.test(b.innerText.trim())&&!b.disabled)`)), t1 = Date.now(); log('Start ' + c); verdict(`${t}: a Start button is there`, /clicked/.test(String(c)), c); if (!/clicked/.test(String(c))) return; (async () => { for (let i = 0; i < 60 && !up(); i++) await sleep(500); recorder() })().catch(() => ''); const t2 = `${t}, after Start`, b = await follow(t2, t1, 300000); judge(t2, b); await afterwards(t2) },
  async control() { recorder(); const t = 'control, v1.4.323 again', at = await open(t, OLD, off, 300000); judge(t, at); await afterwards(t) }
}
export async function run(mode, auto = false) { app(); try { await make(auto); await modes[mode]() } catch (e) { verdict(mode, null, 'THREW ' + (e.stack || e)); await q.shot('threw').catch(() => '') } log('\n' + verdicts.join('\n')); await q.killApp().catch(() => ''); process.exit(0) }
