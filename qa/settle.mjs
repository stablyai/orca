// #81255: automatic moves paused (QA switch at 0, the percent in the code): nothing moves alone, a cut-off move settles, an old waiting move is released
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { asPrerelease } from './released.mjs'
import { readFileSync } from 'node:fs'
const { step, log, js, guest } = q, NEW = q.root, OLD = 'D:\\a\\v322', S0 = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: '0' }, ON = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' }, off = { ORCA_WSL_MOVE_AUTO: '0' }
const use = (r) => { q.setRoot(r); log(`== build ${r === OLD ? 'v1.4.322' : 'under test'} ${q.sh('git', ['-C', r, 'rev-parse', 'HEAD'])}`); asPrerelease() }
const journal = (tag) => q.stateFiles(tag).filter((f) => /orcad-migration-cutovers-wsl[\\/].*\.json$/.test(f)).map((f) => { const t = readFileSync(f, 'utf8'); return `${f.split(/[\\/]/).pop().slice(0, 8)} ${(t.match(/"(phase|initiator)":\s*"[^"]*"/g) || []).join(' ')}` }).sort()
const record = (tag) => q.stateFiles(tag).filter((f) => /orchestrator.*\.json$/i.test(f)).map((f) => { const t = readFileSync(f, 'utf8'); try { return JSON.stringify(JSON.parse(t)).slice(0, 700) } catch { return t.slice(0, 700) } })
const page = () => js(`return {born:Math.round(performance.timeOrigin),paths:Object.values(g().worktreesByRepo).flat().map(w=>w.path),hosts:(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state),prompt:document.querySelector('[data-testid=wsl-bridge-move-prompt]')?.innerText.replace(/\\n+/g,' | ')??null,messages:[...document.querySelectorAll('[role=dialog],[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,300))}`)
const row = async (name) => { const r = await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(3500);const s=document.querySelector('[data-settings-section="wsl-hosts"]');return {row:s?.innerText.replace(/\\n+/g,' | ').slice(0,900),buttons:[...(s?.querySelectorAll('button')||[])].map(b=>b.innerText.trim()||b.getAttribute('aria-label'))}`); await q.shot(name); return r }
const look = async (t, tag, live = true) => { log(`=== ${t}`); if (live) { log('SETTINGS ROW ' + JSON.stringify(await row(`${tag}-${t.replace(/\W+/g, '-')}`))); await q.leaveSettings(); await q.sleep(1500); log('WINDOW ' + JSON.stringify(await page())); await q.shot(`${tag}-${t.replace(/\W+/g, '-')}-window`) } log('JOURNAL ' + JSON.stringify(journal(tag))); log('RECORD ' + record(tag).join('\n')); log(`running: [${q.running()}]`) }
const kill = () => step('kill', async () => (await q.killApp()).slice(0, 40))
const quit = () => step('quit', async () => (await q.quitApp()).slice(0, 60))
const paths = (w) => [`\\\\wsl.localhost\\qarun\\home\\u\\${w}\\cw`, `/home/u/${w}/cw`]
const other = (w) => `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\grp\\in`
const row2 = (p) => q.click(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);const e=[...document.querySelectorAll('[role=option][data-worktree-id]')].find(e=>e.dataset.worktreeId===w?.id);if(!e)return [...document.querySelectorAll('[data-worktree-id]')].map(e=>e.dataset.worktreeId.slice(36)).slice(0,8).join();e.scrollIntoView({block:'center'});await zz(400);const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`, { p })
async function begin(tag, w) {
  q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 'unused' + w, '', '')); await step('start app', () => q.startApp(tag, off)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: paths(w)[0] })); await step('add a second project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: other(w) })); await step('add host', () => q.addHost('qarun'), 300); await step('open it', () => openIt(paths(w)[0]))
}
// polls for a move without touching anything but the project, which is opened again every 90 s as a user would
async function watch(tag, w, ms, until = null, alone = false) {
  const [P, L] = paths(w), t0 = Date.now(), seen = []; let last = '', opened = Date.now(), done = false
  while (Date.now() - t0 < ms) {
    let m = null; try { m = await js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.l)`, { l: L }) } catch {}
    const s = JSON.stringify([m, journal(tag), record(tag).map((x) => (x.match(/"state":\{[^}]*\}|"userAsked":true/g) || []).join(' ')), q.running()]); if (s !== last) { seen.push([Math.round((Date.now() - t0) / 1000), JSON.parse(s)]); last = s }
    if (until?.(m, tag)) { done = true; break }
    if (!alone && !m && Date.now() - opened > 90000) { opened = Date.now(); try { await openIt(P) } catch {} } await q.sleep(4000)
  }
  log(`WATCHED ${Math.round((Date.now() - t0) / 1000)} s${until ? `, reached ${done}` : ''}: ${JSON.stringify(seen)}`); return done
}
const state = (tag, k) => record(tag).some((x) => x.includes(`"kind":"${k}"`))
const cases = {
  // same profile, same setup: first the switch at 0, then on, which must move (the control)
  async quiet(tag, w) {
    use(NEW); await begin(tag, w); await quit(); await step('start, switch 0, window hidden (counts as away)', () => q.startApp(tag, S0)); await step('open it', () => openIt(paths(w)[0])); await look('switch 0', tag)
    log(`MOVED WITH 0: ${await watch(tag, w, 420000, (m) => m)}`); await look('switch 0 after 7 min', tag); await quit()
    await step('CONTROL start, switch on', () => q.startApp(tag, ON)); await step('open it', () => openIt(paths(w)[0])); log(`MOVED WITH ON: ${await watch(tag, w, 420000, (m) => m)}`); await look('control', tag); await kill()
  },
  // Orca killed in the commit step, distro stopped; later the distro is started by the user
  // how: connect | open (distro stopped first) | running (distro stays up, nobody clicks anything)
  async cut(tag, w, how, delay) {
    use(NEW); await begin(tag, w); await js(`window.__ed=[];window.api.wslMove.onProgress(e=>window.__ed.push(e.step+(e.phase?':'+e.phase:'')));return 1`); const done = q.moveAll('qarun').catch((e) => String(e.message).slice(0, 80)), t0 = Date.now(); let seen = null
    while (Date.now() - t0 < 90000 && !seen) { try { seen = await js(`return window.__ed.find(x=>/^switching/.test(x))?window.__ed:null`) } catch {} if (!seen) await q.sleep(15) }
    if (delay) await q.sleep(delay); log((await q.killApp()).slice(0, 40) + ` killed ${delay} ms after the commit step began: ${JSON.stringify(seen)}`); await look('killed', tag, false); void done
    if (how === 'running') { await step('start, distro running, switch 0, nothing clicked', () => q.startApp(tag, S0)); await watch(tag, w, 150000, null, true); await look('settled by itself?', tag); await quit(); await step('restart, switch 0', () => q.startApp(tag, S0)); await watch(tag, w, 40000, null, true); await look('after a restart', tag); return void await kill() }
    for (let i = 0; i < 4; i++) { await step('stop the distro, wait 20 s', () => q.stopDistro('qarun')); if (!q.running().includes('qarun')) break }
    if (!journal(tag).some((x) => /blobs-transferred/.test(x))) log('NOTE: this move was not left in doubt')
    await step('start Orca, distro stopped, switch 0', () => q.startApp(tag, S0)); log('distro must stay stopped'); await watch(tag, w, 100000, null, true); await look('distro stopped', tag)
    q.hold('qarun'); log(`distro started by the user, running [${q.running()}]`)
    if (how === 'connect') { await row(tag + '-connect'); log('Connect: ' + await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^Connect$/.test(b.innerText.trim()))`))); await q.leaveSettings() } else log('a real click on the other project of the distro: ' + await row2(other(w)))
    await watch(tag, w, 180000, null, true); await look('distro running again', tag); await step('typing works: open it', () => openIt(paths(w)[0]).catch(String)); await quit()
    await step('restart, switch 0', () => q.startApp(tag, S0)); await watch(tag, w, 60000, null, true); await look('after a restart', tag); await kill(); q.hold('qarun')
  },
  // a move in doubt, distro running, the host's Connect on launch off, that project on screen at the start: no connection until the user clicks it
  async nolaunch(tag, w) {
    use(NEW); await begin(tag, w); const [P] = paths(w), sw = (v) => js(`const h=window.api.runtimeEnvironments.wslHosts;${v === undefined ? '' : `await h.setConnectOnLaunch({environmentId:'wsl:qarun',enabled:${v}});`}return await h.getConnectOnLaunch()`)
    log('Connect on launch ' + JSON.stringify(await sw(false))); await js(`window.__ed=[];window.api.wslMove.onProgress(e=>window.__ed.push(e.step+(e.phase?':'+e.phase:'')));return 1`); const done = q.moveAll('qarun').catch(String), t0 = Date.now(); let seen = false; while (Date.now() - t0 < 90000 && !seen) { try { seen = await js(`return window.__ed.some(x=>/blobs-transferred|^switching/.test(x))`) } catch {} if (!seen) await q.sleep(15) } log((await q.killApp()).slice(0, 40)); void done; await look('killed', tag, false); if (!journal(tag).some((x) => /blobs-transferred/.test(x))) log('NOTE: this move was not left in doubt')
    await step('start with moves off by environment, only to put the project on screen', () => q.startApp(tag, off)); await q.leaveSettings(); await step('open the project', () => openIt(P)); await q.sleep(6000); await quit(); log('JOURNAL ' + JSON.stringify(journal(tag))); await step('start, distro running, switch 0', () => q.startApp(tag, S0)); const hosts = () => js(`return [g().activeWorktreeId?.replace(/^.*?::/,''),(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state),await window.api.runtimeEnvironments.wslHosts.getConnectOnLaunch()]`)
    if ((await hosts())[0] !== P) log('NOTE: the project is not the one on screen: ' + JSON.stringify(await hosts())); for (let i = 0; i < 12; i++) { log(`${i * 10} s, nothing clicked: ` + JSON.stringify(await hosts()) + ' ' + JSON.stringify(journal(tag))); await q.sleep(10000) } await q.shot(tag + '-untouched')
    const after = async (t, n) => { for (let i = 0; i < n; i++) { log(`${i * 10} s after ${t}: ` + JSON.stringify(await hosts()) + ' ' + JSON.stringify(journal(tag))); await q.sleep(10000) } }
    log('click the project already shown: ' + await row2(P)); await after('that click', 6); await q.shot(tag + '-shown-clicked'); log('click the other project: ' + await row2(other(w))); await after('clicking the other one', 12); await look('two minutes after the click', tag); await kill()
  },
  // a move in doubt and a host that Orca itself stopped as idle. To get both, Orca runs with the WSL hosts setting off until the host is idle, then the setting goes on
  async idle(tag, w) {
    use(NEW); await begin(tag, w); await js(`window.__ed=[];window.api.wslMove.onProgress(e=>window.__ed.push(e.step+(e.phase?':'+e.phase:'')));return 1`); log('crash point: ' + await q.mainJs(`const fs=require('fs'),hit=(d)=>{try{const t=typeof d==='string'?d:Buffer.isBuffer(d)||d instanceof Uint8Array?Buffer.from(d).toString('utf8'):'';if(/"phase":\\s*"destination-committed"/.test(t))process.kill(process.pid,'SIGKILL')}catch{}};for(const [o,n,x] of [[fs,'writeFileSync',1],[fs,'writeSync',1],[fs,'writeFile',1],[fs,'write',1],[fs.promises,'writeFile',1]]){const f=o[n];o[n]=function(...a){hit(a[x]);return f.apply(this,a)}}const op=fs.promises.open;fs.promises.open=async function(...a){const h=await op.apply(this,a);for(const n of ['writeFile','write','appendFile']){const f=h[n].bind(h);h[n]=(...b)=>{hit(b[0]);return f(...b)}}return h};require('module').syncBuiltinESMExports();return 'set: the app dies as it writes that the host has committed'`)); const done = q.moveAll('qarun').catch(String); await q.sleep(45000); log('APP STILL THERE: ' + JSON.stringify(await Promise.race([js('return window.__ed??"window reloaded"').catch(() => 'no'), q.sleep(4000).then(() => 'no answer')]))); log((await q.killApp()).slice(0, 60)); log('servers of earlier rounds stopped, their terminals would keep the host awake: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', "pgrep -cf [.]orca; pkill -f [.]orca; sleep 3; pgrep -af [.]orca | cut -c1-120")); void done; await look('killed', tag, false)
    await step('start with moves off by environment, only to change the setting', () => q.startApp(tag, off)); log('setting: ' + await q.setBridge(false)); await step('open Home', () => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>/projects[\\\\/]Home/.test(w.path));g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(4000);return w.path`)); await quit(); log('JOURNAL ' + JSON.stringify(journal(tag)))
    await step('start, switch 0, setting off, Home on screen', () => q.startApp(tag, S0)); const hosts = () => js(`return [g().activeWorktreeId?.replace(/^.*?::/,''),(await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state)]`); let last = '', idle = false
    await row(tag + '-connect'); log('Connect, setting off: ' + await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^Connect$/.test(b.innerText.trim()))`))); await q.sleep(8000); await q.shot(tag + '-connected-off'); await q.leaveSettings()
    for (const t = Date.now(); Date.now() - t < 1500000 && !idle; await q.sleep(5000)) { const h = JSON.stringify([await hosts(), journal(tag), q.running()]); if (h !== last) log(`${Math.round((Date.now() - t) / 1000)} s: ${last = h}`); idle = /=idle/.test(h) } if (!idle) { log('HOST NEVER IDLE, case stopped'); return void await kill() }
    if (!journal(tag).some((x) => /blobs-transferred/.test(x))) log('NOTE: the move is not in doubt any more'); log('setting on: ' + await q.setBridge(true)); log('RECORD ' + record(tag).join())
    last = ''; for (const t = Date.now(); Date.now() - t < 780000; await q.sleep(5000)) { const h = JSON.stringify([await hosts(), journal(tag), q.running(), record(tag).map((x) => (x.match(/"state":\{[^}]*\}/g) || []).join())]); if (h !== last) log(`untouched ${Math.round((Date.now() - t) / 1000)} s: ${last = h}`) } log('13 minutes untouched: ' + JSON.stringify(await hosts())); await q.shot(tag + '-untouched')
    log('click another project of the distro: ' + await row2(other(w))); for (let i = 0; i < 12; i++) { log(`${i * 10} s after: ` + JSON.stringify(await hosts()) + ' ' + JSON.stringify(journal(tag))); await q.sleep(10000) } await look('two minutes after the click', tag); await kill()
  },
  // v1.4.322 waits on a busy terminal; asked: the user pressed the row's button there, so the move is theirs and must still finish
  async waiting(tag, w, asked) {
    use(OLD); await begin(tag, w); await step('busy terminal', async () => { const f = await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);if(!(g().tabsByWorktree[w.id]||[]).length){g().createTab(w.id);await zz(6000)}const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return [!!t,(g().tabsByWorktree[w.id]||[]).map(t=>t.title)]`, { p: paths(w)[0] }); await q.type('sleep 54321'); const W = await q.win(); await W.press('Enter', 13); await q.sleep(500); await W.send('Input.dispatchKeyEvent', { type: 'char', text: '\r' }); W.close(); await q.sleep(3000); return [f, busy()] }); await q.shot(tag + '-busy'); await quit()
    await step('v1.4.322 again, automatic moves on', () => q.startApp(tag, ON)); await step('open it', () => openIt(paths(w)[0])); const d = await watch(tag, w, 420000, (m, t) => m || state(t, 'deferred')); await look('v322 waiting', tag); if (!d || !state(tag, 'deferred')) { log('NO WAITING MOVE, case stopped'); return void await kill() }
    if (asked) { const r = await row(tag + '-ask'); log(JSON.stringify(r.buttons)); log('row button: ' + await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^(Check again|Move|Retry)$/.test(b.innerText.trim()))`))); await q.sleep(8000); await look('asked by the user', tag) }
    await quit(); log('busy: ' + busy()); use(NEW); await step('update: build under test, switch 0', () => q.startApp(tag, S0)); await q.sleep(8000); await step('open it', () => openIt(paths(w)[0])); await look('after the update', tag); await watch(tag, w, 150000); await look('after the update, 2 min later', tag); log('busy: ' + busy())
    log('the work ends: ' + q.wsl('-d', 'qarun', '-u', 'root', '--', 'pkill', '-f', '^sleep 54321')); log('busy: ' + busy()); log(`MOVED AFTER THE WORK ENDED: ${await watch(tag, w, asked ? 900000 : 420000, (m) => m)} (expected ${!!asked})`); await look('end', tag); await kill()
  }
}
const busy = () => q.wsl('-d', 'qarun', '-u', 'u', '--', 'pgrep', '-af', '^sleep 54321')
export async function run(...list) { app(); let i = 0; for (const [n, ...a] of list) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; log(`##### ${n} ${a}`); try { await cases[n]('se' + id, 's' + id, ...a) } catch (e) { log(`CASE ${n} THREW ${e.stack}`); try { await q.killApp() } catch {} } } process.exit(0) }
