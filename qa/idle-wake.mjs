// #82957: what may start a WSL host that Orca stopped as idle, or a stopped distro. Reload, restart and changing windows must not; a user's click must. Idle time shortened to 90 s by the test variable; stand-in claude, made-up account
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { server } from './idle-host.mjs'
import { ready } from './bridge-drop.mjs'
import { menu } from './missing-workspace-texts.mjs'
const { step, log, js, sleep } = q, ENV = { ORCA_WSL_MOVE_AUTO: '0', ORCA_E2E_ORCAD_IDLE_TIMEOUT_MS: '90000' }, short = (x, n = 1200) => JSON.stringify(x)?.slice(0, n), up = () => q.running().split(',').includes('qarun')
const as = (u, s, ms = 60000) => { const r = spawnSync('wsl.exe', ['-d', 'qarun', '-u', u, '--', 'bash', '-s'], { input: s + '\n', encoding: 'utf8', timeout: ms, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }, wp = (p) => `/mnt/${p[0].toLowerCase()}${p.slice(2).replaceAll('\\', '/')}`
const LOCAL = 'C:\\qawake\\other', state = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.state).join()`).catch(String), gone = (v) => /no server|distro stopped/.test(v)
const activate = (p) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p);if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(4000);return w.path`, { p: p.replaceAll('\\', '/').toLowerCase() })
const fileTab = (file = null) => js(`const id=g().activeWorktreeId,w=Object.values(g().worktreesByRepo).flat().find(w=>w.id===id);await g().openFile({filePath:A.file??w.path+'/a.txt',relativePath:A.file??'a.txt',worktreeId:id,language:'plaintext',mode:'edit'});await zz(2500);for(const t of [...(g().tabsByWorktree[id]||[])])g().closeTab(t.id);await zz(3000);return (g().unifiedTabsByWorktree[id]||[]).map(t=>[t.contentType,t.label])`, { file })
/** the host workspace keeps only a file tab, nothing runs, and Orca stops the host; false when it does not */
async function rest(t, P, local, file) {
  log(`${t}: ` + short([await activate(P), await fileTab(file)])); if (local) log('on screen now ' + short(await activate(LOCAL))); log('ended ' + as('root', `pkill -KILL -f shell-ready/bash/rcfile; pkill -x claude; sleep 2; echo ok`)); let v; const t0 = Date.now(); while (Date.now() - t0 < 400000) { v = server(); if (gone(v)) break; await sleep(4000) }
  if (!gone(v)) { log(`RESULT ${t}: SETUP, the host did not stop as idle in 400 s; ${as('root', "ps -eo pid,user,comm,args | cut -c1-130 | tail -20")}`); await q.shot(t.replace(/\W+/g, '-') + '-not-idle'); return false } await sleep(20000); v = server(); log(`${t}: idle after ${Math.round((Date.now() - t0) / 1000)} s, ${v}, ${await state()}`); return gone(v)
}
const quiet = async (ms) => { const t = Date.now(); while (Date.now() - t < ms) { const v = server(); if (!gone(v)) return Date.now() - t; await sleep(2000) } return null }
const wake = async (t, how, find) => { await tip(); const c = await q.click(find), ms = /clicked/.test(String(c)) ? await quiet(60000) : null, ok = ms !== null && await ready(60); await q.shot(t.replace(/\W+/g, '-')); log(`RESULT ${t}, ${how}: ${c}; server ${ms === null ? 'DID NOT START in 60 s' : `started, seen after ${ms} ms`}, host ready ${ok}, ${await state()}`) }
const cardOf = (path) => q.rect(`(()=>{const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===${JSON.stringify(path)});return [...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId===w?.id&&e.getClientRects().length)})()`)
async function setup(tag, w) {
  q.hold('qarun'); q.buildAgent(); const out = join(q.bin, 'claude-linux'); log('build ' + q.sh(join(q.root, 'node_modules', 'bun', 'bin', 'bun.exe'), ['build', '--compile', '--target=bun-linux-x64', join(import.meta.dirname, 'stand-in-claude.cjs'), '--outfile', out], 240000).slice(-120))
  log(as('root', `mkdir -p /opt/qa-agent && cp '${wp(out)}' /opt/qa-agent/claude && chmod 755 /opt/qa-agent/claude && chown -R u /opt/qa-agent && ln -sf /opt/qa-agent/claude /usr/local/bin/claude; ls -l /usr/local/bin`)); log(q.guest('qarun', 'guest-811.sh', w, 'unused' + w, '', ''))
  q.sh('git', ['init', '-q', '-b', 'main', LOCAL]); q.sh('git', ['-C', LOCAL, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base'])
  await step('start app', () => q.startApp(tag, ENV)); await step('settings', q.basics); await step('add host', () => q.addHost('qarun'), 300); await step('project on the host', () => js(`const r=await g().addRepoPath(A.p,'git',{runtimeEnvironmentId:'wsl:qarun'});await zz(4000);return r&&[r.path,r.executionHostId]`, { p: `/home/u/${w}/cw` })); await step('project on C:', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return r?.path`, { p: LOCAL })); return `/home/u/${w}/cw`
}
/** the tip that covers the cards on a new profile */
const tip = async () => { for (let i = 0; i < 3; i++) { const c = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&/^Got it$/.test(b.innerText.trim()))`)); if (!/clicked/.test(String(c))) return; log('tip closed'); await sleep(900) } }
const cases = {
  /** #83639: the editor in front at the reload holds a file of a sibling workspace on the same host, opened by its absolute path as a terminal link does */
  async sibling(tag, w) {
    const P = await setup(tag, w), S = `/home/u/${w}/sib`, F = S + '/a.txt', front = () => js(`const f=g().openFiles.find(f=>f.id===g().activeFileId),all=Object.values(g().worktreesByRepo).flat(),p=id=>all.find(w=>w.id===id)?.path??id;return {workspace:p(g().activeWorktreeId),file:f?.filePath,fileIn:p(f?.worktreeId),relative:f?.relativePath,grant:!!f?.terminalArtifactGrantId,files:g().openFiles.map(f=>[f.filePath,p(f.worktreeId)]),error:[...document.querySelectorAll('[role=alert],[data-sonner-toast]')].map(e=>e.innerText.slice(0,200))}`).catch(String)
    log('sibling ' + as('u', `cd ${P} && git worktree add -q -b sib ${S}; git worktree list`)); await js(`const r=g().repos.find(r=>r.path===A.P);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await zz(1000);await g().fetchWorktrees(r.id);await zz(4000);return 1`, { P }); const all = await js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`); log('workspaces ' + short(all)); if (!all.includes(S)) return log('RESULT sibling: SETUP, the sibling workspace is not listed')
    if (!await rest('sibling', P, false, F)) return; const before = await front(); log('in front before the reload ' + short(before)); await q.shot('sibling-before'); if (before.workspace !== P || before.file !== F || before.fileIn !== P) return log('RESULT sibling: SETUP, not a sibling file in the open workspace')
    await js(`setTimeout(()=>location.reload(),200);return 1`); await sleep(9000); const first = await front(), ms = await quiet(150000), after = await front(); await q.shot('sibling-reload'); log(`9 s after the reload ${short(first)}`)
    log(`RESULT reload with a sibling's file in front: server ${ms === null ? 'stayed stopped for 150 s' : `STARTED BY ITSELF, seen ${ms + 9000} ms after the reload`}, distro running ${up()}, ${await state()}; Orca ${after.workspace === S ? 'moved the tab and opened the sibling workspace' : 'did NOT move the tab to the sibling: the case under test was not reached'}; ${short(after)}`)
    if (ms === null) await wake('sibling, restored tab', 'click on the restored tab', q.rect(`[...document.querySelectorAll('[data-tab-id]')].find(e=>e.getClientRects().length&&/a\\.txt/.test(e.innerText))`)); log('at the end ' + short(await front()))
  },
  async automatic(tag, w) {
    const P = await setup(tag, w)
    if (await rest('reload', P)) { await js(`setTimeout(()=>location.reload(),200);return 1`); await sleep(9000); const ms = await quiet(150000); await q.shot('reload'); log(`RESULT reload of the window with the host's workspace open: server ${ms === null ? 'stayed stopped for 150 s' : `STARTED BY ITSELF, seen ${ms + 9000} ms after the reload`}, ${await state()}`); if (ms === null) await wake('reload, then its own card', 'click on the workspace that is already open', cardOf(P)) }
    if (await rest('two windows', P)) {
      const id = await js(`return g().activeWorktreeId`); await activate(LOCAL); log('second window ' + short(await menu(id, '/^Open in New Window/'), 900)); await sleep(12000); const n = await q.mainJs(`return require('electron').BrowserWindow.getAllWindows().length`)
      if (n < 2) log('RESULT two windows: SETUP, no second window'); else { if (!gone(server())) log('opening the second window started the host; it must rest again'); await sleep(140000); const before = server(); if (!gone(before)) log(`RESULT two windows: SETUP, host not idle with two windows, ${before}`); else { for (let k = 0; k < 6; k++) { await q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[${k % 2}];w.show();w.focus();return w.id`); await sleep(5000) } const ms = await quiet(90000); await q.shot('two-windows'); log(`RESULT changing between two windows 6 times: server ${ms === null ? 'stayed stopped' : `STARTED, seen ${ms} ms after the last change`}, ${await state()}`) } }
    }
    await activate(P); await sleep(6000); await q.killApp(); let since = Date.now(); q.wsl('--terminate', 'qarun'); for (const t = Date.now(); Date.now() - t < 120000 && Date.now() - since < 20000; await sleep(500)) if (up()) { since = Date.now(); q.wsl('--terminate', 'qarun') }
    if (up()) return log('RESULT restart: SETUP, the distro does not stay stopped'); await step('start with the distro stopped', () => q.startApp(tag, ENV)); let on = null; for (const t = Date.now(); Date.now() - t < 150000 && on === null; await sleep(500)) if (up()) on = Date.now() - t; await q.shot('restart'); log(`RESULT restart with the distro stopped, the host's workspace open: the distro ${on === null ? 'stayed stopped for 150 s' : `STARTED BY ITSELF after ${on} ms`}, ${await state()}`)
  },
  async windows(tag, w) {
    const P = await setup(tag, w)
    if (await rest('two windows', P)) {
      const id = await js(`return g().activeWorktreeId`); await activate(LOCAL); log('second window ' + short(await menu(id, '/^Open in New Window/'), 900)); await sleep(12000); const n = await q.mainJs(`return require('electron').BrowserWindow.getAllWindows().length`)
      if (n < 2) log('RESULT two windows: SETUP, no second window'); else { if (!gone(server())) log('opening the second window started the host; it must rest again'); await sleep(140000); const before = server(); if (!gone(before)) log(`RESULT two windows: SETUP, host not idle with two windows, ${before}`); else { for (let k = 0; k < 6; k++) { await q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[${k % 2}];w.show();w.focus();return w.id`); await sleep(5000) } const ms = await quiet(90000); await q.shot('two-windows'); log(`RESULT changing between two windows 6 times: server ${ms === null ? 'stayed stopped' : `STARTED, seen ${ms} ms after the last change`}, ${await state()}`) } }
    }
  },
  /** the active Windows project is removed; the only other workspace is on the host, distro stopped */
  async removal(tag, w) {
    const P = await setup(tag, w); if (!await rest('removal', P, true)) return
    let since = Date.now(); q.wsl('--terminate', 'qarun'); for (const t = Date.now(); Date.now() - t < 120000 && Date.now() - since < 20000; await sleep(500)) if (up()) { since = Date.now(); q.wsl('--terminate', 'qarun') }
    if (up()) return log('RESULT removal: SETUP, the distro does not stay stopped')
    const seen = () => js(`const id=g().activeWorktreeId,all=Object.values(g().worktreesByRepo).flat();return {active:all.find(w=>w.id===id)?.path??id,view:g().activeView,all:all.map(w=>[w.path,w.hostId]),repos:g().repos.map(r=>r.path)}`)
    const before = await seen(); log('before ' + short(before)); await q.shot('removal-before'); if (!/qawake/.test(before.active ?? '') || before.all.some(([p]) => !/qawake|cw$|projects.Home$/.test(p))) return log('RESULT removal: SETUP, not the active Windows project plus one host workspace')
    const id = await js(`return g().activeWorktreeId`); let on = null; log('Remove Project ' + short(await menu(id, '/^Remove Project/'), 2500))
    for (const t = Date.now(); Date.now() - t < 150000 && on === null; await sleep(500)) if (up()) on = Date.now() - t
    const after = await seen(); await q.shot('removal-after'); log('after ' + short(after)); if (after.repos.some((p) => /qawake/.test(p))) return log('RESULT removal: SETUP, the project was not removed')
    log(`RESULT removal of the active Windows project: Orca then shows ${after.active ?? 'NO WORKSPACE'}; the distro ${on === null ? 'stayed stopped for 150 s' : `STARTED after ${on} ms`}, ${await state()}`)
  },
  async clicks(tag, w) {
    const P = await setup(tag, w); await openIt(P); for (let i = 0; i < 4; i++) { const r = await step('new chat', () => q.newChat('turn-1 row'), 400); if (!/NOCARD|NOCHAT/.test(JSON.stringify(r))) break; await q.esc(); await sleep(4000) } await sleep(10000); await tip(); await js(`g().setAgentActivityDisplayMode('full');await zz(1500);return 1`); await q.shot('chat')
    const rows = () => js(`return [...document.querySelectorAll('[data-workspace-agent-row]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,120))`); log('agent rows ' + short(await rows()))
    if (await rest('agent row', P, true)) { log('agent rows ' + short(await rows())); await wake('agent row', 'click on the agent row under the card', q.rect(`(()=>{const l=[...document.querySelectorAll('[data-workspace-agent-row]')].filter(e=>e.getClientRects().length&&e.innerText.trim());return l.find(e=>/row/.test(e.innerText))??l[0]})()`)) }
    if (await rest('tab search', P, true)) { log('search opened ' + await q.click(q.rect(`[...document.querySelectorAll('button,[role=button],input')].filter(e=>e.getClientRects().length).find(e=>/^Search$/.test((e.innerText||e.placeholder||'').trim()))`))); await sleep(2000); await q.type('a.txt'); await sleep(2500); await q.shot('tab-search-list'); log('listed ' + short(await js(`return [...document.querySelectorAll('[role=option],[cmdk-item]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,120))`), 3000)); await wake('tab search', 'click on the found tab', q.rect(`[...document.querySelectorAll('[role=option],[role=menuitem],[cmdk-item]')].filter(e=>e.getClientRects().length).find(e=>/a\\.txt/.test(e.innerText)&&!/Open URL|https:/.test(e.innerText))`)); await q.esc() }
    if (await rest('workspace', P, true)) await wake('workspace', 'click on the workspace card', cardOf(P))
  }
}
export async function run(name) { app(); const id = Date.now().toString(36).slice(-4); try { await cases[name]('iw' + id, 'iw' + id) } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} process.exit(0) } }
