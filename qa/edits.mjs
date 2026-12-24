// #81269: unsaved edits made before a move, with everything its author asked to save at each step
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt, saved, text } from './drafts.mjs'
import { asPrerelease } from './released.mjs'
import { readFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
const { step, log, js, guest } = q
const VIEW = `[...document.querySelectorAll('.monaco-editor .view-lines')].find(e=>e.offsetParent)`, off = { ORCA_WSL_MOVE_AUTO: '0' }
const state = () => js(`return {active:g().activeWorktreeId?.replace(/^.*?::/,''),editorDrafts:Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).slice(-90),v.slice(0,60)]),strandedEditorDrafts:Object.entries(g().strandedEditorDrafts||{}).map(([k,v])=>[k,JSON.stringify(v).slice(0,500)]),open:(g().openFiles||[]).map(f=>[f.worktreeId.replace(/^.*?::/,''),f.filePath,f.mode,f.isDirty,f.isUntitled||false]),tabs:Object.entries(g().unifiedTabsByWorktree||{}).map(([k,v])=>[k.replace(/^.*?::/,''),v.map(t=>t.contentType+':'+t.label)]),editors:[...document.querySelectorAll('.monaco-editor .view-lines')].map(e=>[!!e.offsetParent,e.innerText.slice(0,60)])}`)
const file = (tag, re) => q.stateFiles(tag).filter((f) => re.test(f)).map((f) => [f, readFileSync(f, 'utf8')])
export async function dump(t, tag, w, live = true) {
  log(`=== ${t}`); if (live) { log('WINDOW ' + JSON.stringify(await state())); await q.shot(`${tag}-${t.replace(/\W+/g, '-')}`) }
  for (const [, x] of file(tag, /remote-server-desktop-overlay\.json$/)) log('OVERLAY ' + x.slice(0, 9000))
  for (const [, x] of file(tag, /remote-server-last-seen\.json$/)) for (const [h, s] of Object.entries(JSON.parse(x).servers ?? {})) for (const [k, v] of Object.entries(s.workspaces ?? {})) if (k.includes(w)) log(`LAST SEEN ${h} ${k.replace(/^.*?::/, '')} editorFiles=${JSON.stringify(v.editorFiles)} tabs=${JSON.stringify(v.tabs)}`.slice(0, 1500))
  log('ROWS\n' + saved(tag, [`/${w}/`, `/t${w}/`]).split('\n').filter((l) => /^ENTRY/.test(l) && !/cutovers|overlay|last-seen/.test(l)).map((l) => l.slice(0, 700)).join('\n'))
  for (const [f, x] of file(tag, /orcad-migration-cutovers-wsl[\\/].*\.json$/)) { const o = []; const walk = (v) => { if (v && typeof v === 'object') for (const [k, y] of Object.entries(v)) { if (/^(phase|migrationId|seededHostWorkspaceIds)$/.test(k)) o.push(`${k}=${JSON.stringify(y)}`); else walk(y) } }; try { walk(JSON.parse(x)) } catch (e) { o.push(String(e)) } log(`MOVE RECORD ${f.split(/[\\/]/).pop()} ${[...new Set(o)].join(' ').slice(0, 900)}`) }
}
const names = () => js(`return [...document.querySelectorAll('[role=tab],[data-tab-id]')].filter(e=>e.offsetParent&&e.innerText.trim()).map(e=>e.innerText.trim().slice(0,50))`)
const openTabs = async (p, tag) => { // clicks every file tab of a workspace and reads it
  await step('open ' + p, () => openIt(p)); const l = await names(); log(`tabs shown: ${JSON.stringify(l)}`)
  for (let i = 0; i < l.length; i++) if (/txt|ntitled|ecover|Editor/i.test(l[i])) { log(await q.click(`const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].filter(e=>e.offsetParent&&e.innerText.trim())[${i}];if(!e)return null;e.scrollIntoView({block:'nearest',inline:'center'});await zz(400);const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`)); await q.sleep(3000); log(`TAB ${p} "${l[i]}" shows ${JSON.stringify(await text())}`); await q.shot(`${tag}-${p.replace(/\W+/g, '-')}-${i}-${Date.now() % 1e5}`) }
}
async function begin(tag, w, connect = true) {
  log(`##### ${tag}`); q.hold('qarun'); log(guest('qarun', 'guest-811.sh', w, 't' + w, 'wt', '')); q.wsl('-d', 'qarun', '-u', 'u', '--', 'git', '-C', `/home/u/${w}/cw`, 'worktree', 'add', '-q', '-b', 'ord', `/home/u/${w}/ord`)
  const U = `\\\\wsl.localhost\\qarun\\home\\u\\${w}\\`, P = [['cw', U + 'cw', `/home/u/${w}/cw`], ['ord', U + 'ord', `/home/u/${w}/ord`], ['wt', `C:\\t${w}\\wt`, `/mnt/c/t${w}/wt`]]
  await step('start app', () => q.startApp(tag, off)); await step('settings', q.basics)
  await step('add project', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(1500);await g().updateRepo(r.id,{externalWorktreeVisibility:'show'});await g().fetchWorktrees(r.id);await zz(2500);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: U + 'cw' }))
  if (connect) await step('add host', () => q.addHost('qarun'), 300)
  for (const [n, p] of P) { const a = await step('open ' + n, () => openIt(p)); await js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return 1`, { f: a.path + '\\a.txt', id: a.id }); await step('type ' + n, async () => { const c = await q.click(q.rect(VIEW)); await q.type(`DRAFT-${n} `); return [c, await text()] }) }
  await q.sleep(8000); return P
}
const again = async (t, tag, w, P) => { await step(t, () => q.startApp(tag, off)); await q.sleep(12000); await dump(t, tag, w); for (const [, a, l] of P) { const there = await js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path).find(p=>p===A.a||p===A.l)`, { a, l }); await openTabs(there ?? l, tag) } await dump(t + ', tabs opened', tag, w) }
const kill = (ms = 6000) => step('kill', async () => { await q.sleep(ms); return (await q.killApp()).slice(0, 40) })
// presses Reopen on the message as soon as it is there, as a user who sees it would
async function pressReopen() { for (const t0 = Date.now(); Date.now() - t0 < 90000; await q.sleep(300)) { try { const c = await q.click(q.rect(`[...document.querySelectorAll('[data-sonner-toast] button')].find(b=>/^Reopen$/.test(b.innerText.trim()))`)); if (c.startsWith('clicked')) return `Reopen ${c} after ${Date.now() - t0} ms` } catch {} } return 'no Reopen button seen in 90 s' }
export async function known(tag, w, re) {
  const P = await begin(tag, w); await dump('before the move', tag, w); const pressed = re ? pressReopen() : null; await step('move', () => q.moveAll('qarun'), 2500); if (re) log(await pressed); await dump('after the reload', tag, w); if (!re) await reopen(tag, w); await q.leaveSettings(); await q.sleep(8000)
  for (const [, , l] of P) await openTabs(l, tag); await dump('after opening the tabs', tag, w); await kill(); await dump('killed', tag, w, false); await again('restart', tag, w, P)
  // the user closes the tab and picks Don't Save
  await step('open main checkout', () => openIt(P[0][2])); log('close its tab: ' + await q.click(`const t=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText));if(!t)return null;const b=t.querySelector('button[aria-label^="Close"]')||t.parentElement.querySelector('button[aria-label^="Close"]');if(!b)return 'no button';const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`)); await q.sleep(2000)
  log('dialog: ' + JSON.stringify(await js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`))); await q.shot(tag + '-discard'); log(await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^Don.t Save$/.test(b.innerText.trim()))`))); await q.sleep(8000); await dump('after Don-t Save', tag, w)
  await step('quit', async () => (await q.quitApp()).slice(0, 60)); await again('restart after the discard', tag, w, P); await kill()
}
// text typed in the moved tab, then a restart while the distro is still stopped; the newer text must win over the moved one
const focused = () => js(`const a=document.activeElement,e=a?.closest('.monaco-editor');return {doc:document.hasFocus(),tag:a?.className?.slice?.(0,40),shown:!!e?.offsetParent,uri:e?.getAttribute('data-uri'),text:e?.querySelector('.view-lines')?.innerText.slice(0,40),editors:document.querySelectorAll('.monaco-editor .view-lines').length}`)
export async function late(tag, w) {
  const P = await begin(tag, w); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(6000); const L = P[0][2]
  await openTabs(L, tag); await step('type in the moved tab', async () => { const c = await q.click(q.rect(VIEW)), f = [await focused()]; await q.sleep(400); f.push(await focused()); await q.type('NEWER '); f.push(await focused()); return [c, f, await text(), await js(`return Object.entries(g().editorDrafts||{}).map(([k,v])=>[decodeURIComponent(k).slice(-40),v])`)] }); await dump('typed after the move', tag, w); await kill(8000)
  for (let i = 0; i < 4; i++) { await step('stop the distro, wait 20 s', () => q.stopDistro('qarun')); if (!q.running().includes('qarun')) break }
  log(`running before the start: ${JSON.stringify(q.running())}`); await step('start with the distro stopped', () => q.startApp(tag, off)); await q.sleep(12000); await dump('distro stopped', tag, w); await openTabs(L, tag); await dump('distro stopped, tab opened', tag, w); log(`running: ${JSON.stringify(q.running())}`)
  q.hold('qarun'); await step('connect the host with its own button', async () => { await js(`g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});await zz(3000);return 1`); const c = await q.click(q.rect(`[...document.querySelectorAll('[data-settings-section="wsl-hosts"] button')].find(b=>/^Connect$/.test(b.innerText.trim()))`)); await q.shot(tag + '-connect'); const st = await js(`for(let i=0;i<60;i++){const s=await window.api.runtimeEnvironments.wslHosts.getStatuses();if(s.some(x=>x.distro==='qarun'&&x.state==='ready'))return s;await zz(1000)}return await window.api.runtimeEnvironments.wslHosts.getStatuses()`); await q.leaveSettings(); return [c, st] }, 500); await q.sleep(10000); await dump('host connected again', tag, w)
  for (const [, , l] of P) await openTabs(l, tag); await dump('host connected, tabs opened', tag, w); await kill(); await again('restart', tag, w, P); await kill()
}
// the message about a closed file: does Reopen bring the edit back?
const reopen = async (tag, w) => { const m = await js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`); log('MESSAGES ' + JSON.stringify(m)); if (!/Reopen/.test(JSON.stringify(m))) return; log('Reopen: ' + await q.click(q.rect(`[...document.querySelectorAll('[data-sonner-toast] button')].find(b=>/^Reopen$/.test(b.innerText.trim()))`))); await q.sleep(5000); await dump('after Reopen', tag, w) }
const watchSteps = () => js(`window.__ed=[];window.api.wslMove.onProgress(e=>window.__ed.push(e.step+(e.phase?':'+e.phase:'')));return 1`)
export async function crash(tag, w, at, delay) {
  const P = await begin(tag, w); await dump('before the move', tag, w); await watchSteps(); const done = q.moveAll('qarun').catch((e) => 'cut off: ' + String(e.message).slice(0, 80)), t0 = Date.now(); let seen = null
  while (Date.now() - t0 < 90000 && !seen) { try { seen = await js(`return window.__ed.find(x=>new RegExp(A.r).test(x))?window.__ed:null`, { r: at }) } catch {} if (!seen) await q.sleep(15) }
  if (delay) await q.sleep(delay); const steps = await Promise.race([js(`return [window.__ed,[...document.querySelectorAll('[role=dialog]')].map(d=>d.innerText.replace(/\\n+/g,' | ').slice(0,300))]`).catch(() => 'reloading'), q.sleep(300)]); log(`killing ${delay} ms after ${at}: steps ${JSON.stringify(seen)}, just before ${JSON.stringify(steps)}`); log((await q.killApp()).slice(0, 40)); await dump('killed during the move', tag, w, false)
  await again('restart after the kill', tag, w, P); await kill(); await again('second restart', tag, w, P); await kill(); done.then?.(() => {})
}
// a move cancelled before the commit, more text typed, then a second move: the text on screen must arrive
export async function again2(tag, w, at) {
  const P = await begin(tag, w); await dump('before the first move', tag, w)
  await js(`window.__ed=[];window.api.wslMove.onProgress(async e=>{window.__ed.push(e.step+(e.phase?':'+e.phase:''));if(!window.__c&&new RegExp(A.r).test(window.__ed.at(-1))){window.__c=1;window.__ed.push('CANCEL '+await window.api.wslMove.cancel('qarun'))}});return 1`, { r: at })
  await step('first move, cancelled at ' + at, () => q.moveAll('qarun'), 2500); log('steps ' + JSON.stringify(await js('return window.__ed??"window reloaded"'))); await dump('after the cancelled move', tag, w)
  if (!(await js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.p)`, { p: P[0][1] }))) { log('NOT CANCELLED, case stopped'); return void await kill() }
  await q.leaveSettings(); for (const [n, p] of P.slice(0, 2)) { await openTabs(p, tag); await step('type more ' + n, async () => { const c = await q.click(q.rect(VIEW)); await q.type(`CURRENT-${n} `); return [c, await text()] }) } await q.sleep(8000); await dump('typed after the cancelled move', tag, w)
  await step('second move', () => q.moveAll('qarun'), 2500); await dump('after the second move', tag, w); await q.leaveSettings(); for (const [, , l] of P) await openTabs(l, tag); await dump('second move, tabs opened', tag, w); await kill(); await again('restart', tag, w, P); await kill()
}
// automatic move to a host no window has ever connected to; more text right after the reload and an immediate restart, then Don't Save and a restart
export async function fresh(tag, w) {
  const P = await begin(tag, w, false), L = P[0][2]; asPrerelease(); await q.setBridge(true); await step('quit', () => q.quitApp()); await step('start, automatic moves on, hidden window counts as away', () => q.startApp(tag, { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on' })); log('hosts before the move ' + JSON.stringify(await js('return await window.api.runtimeEnvironments.wslHosts.getStatuses()')))
  const has = () => Promise.race([js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.p)`, { p: L }).catch(() => null), q.sleep(4000)]); let ok = false, last = Date.now(); await openIt(P[0][1]).catch(() => {})
  for (const t = Date.now(); Date.now() - t < 420000 && !ok; await q.sleep(500)) { ok = (await has()) === true; if (ok) log(`moved after ${Date.now() - t} ms`); else if (Date.now() - last > 90000) { last = Date.now(); await openIt(P[0][1]).catch(() => {}) } } if (!ok) { log('NO AUTOMATIC MOVE, case stopped'); return void await kill() }
  await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(1500);return 1`, { p: L }); const T = `const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`; log(await q.click(T)); await q.sleep(1500)
  log(await q.click(q.rect(VIEW))); await q.type('NEWER '); log('typed: ' + JSON.stringify(await text())); await step('quit at once', () => q.quitApp()); await again('restart', tag, w, P)
  await step('open main checkout', () => openIt(L)); log('close its tab: ' + await q.click(`const t=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText));const b=t?.querySelector('button[aria-label^="Close"]')||t?.parentElement.querySelector('button[aria-label^="Close"]');if(!b)return 'no button';const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`)); await q.sleep(2000); log(await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^Don.t Save$/.test(b.innerText.trim()))`))); await q.sleep(4000)
  await step('quit', () => q.quitApp()); await again('restart after the discard', tag, w, P); await kill()
}
const TAB = `const e=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText));if(!e)return null;const r=e.getBoundingClientRect();return [r.x+r.width/3,r.y+r.height/2]`
const CLOSE = `const t=[...document.querySelectorAll('[role=tab],[data-tab-id]')].find(e=>e.offsetParent&&/a\\.txt/.test(e.innerText));const b=t?.querySelector('button[aria-label^="Close"]')||t?.parentElement.querySelector('button[aria-label^="Close"]');if(!b)return 'no button';const r=b.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]`
const dialogs = () => js(`return [...document.querySelectorAll('[role=dialog],[role=alertdialog]')].map(e=>e.innerText.replace(/\\n+/g,' | '))`)
const dont = () => q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^Don.t Save$/.test(b.innerText.trim()))`))
// right after the reload of a move, before anything has settled: type, discard or save; then a restart at once
export async function early(tag, w, what) {
  const P = await begin(tag, w), L = P[0][2], born = await js('return performance.timeOrigin'); await openIt(P[0][1]); const done = q.moveAll('qarun').catch(String); let up = false
  for (const t = Date.now(); Date.now() - t < 120000 && !up; await q.sleep(50)) up = (await Promise.race([js(`return performance.timeOrigin!==A.b&&!!g()&&Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.p)`, { b: born, p: L }).catch(() => false), q.sleep(2000)])) === true
  const age = () => js('return Math.round(performance.now())'); log(`page after the move is up: ${up}, age ${await age()} ms`)
  await js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);g().setActiveView('terminal');g().setActiveWorktree(w.id);return 1`, { p: L }); let c = null; for (let i = 0; i < 60 && !/^clicked/.test(c ?? ''); i++) { c = await q.click(TAB); if (!/^clicked/.test(c)) await q.sleep(100) } log(`its tab ${c}, page age ${await age()} ms`)
  if (what === 'discard') { let b = ''; for (let i = 0; i < 30 && !/^clicked/.test(b); i++) { b = await q.click(CLOSE); if (!/^clicked/.test(b)) await q.sleep(100) } for (let i = 0; i < 30 && !(await dialogs()).length; i++) await q.sleep(100); log(`close ${b}, asks ${JSON.stringify(await dialogs())}`); log(`Don't Save: ${await dont()}, page age ${await age()} ms`) }
  else { let v = ''; for (let i = 0; i < 60 && !/^clicked/.test(v); i++) { v = await q.click(q.rect(VIEW)); if (!/^clicked/.test(v)) await q.sleep(100) } if (what === 'type') await q.type('NEWER '); else { await q.ctrl('s', 83); await q.sleep(1200) } log(`${what}: ${v}, page age ${await age()} ms, shows ${JSON.stringify(await text())}`) }
  log('HOST STATE THEN ' + JSON.stringify(await js('return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+"="+x.state)'))); await q.sleep(what === 'type' ? 1500 : 300); log((await q.killApp()).slice(0, 40)); void done; log('on disk: ' + q.wsl('-d', 'qarun', '-u', 'u', '--', 'cat', L + '/a.txt')); await dump('killed right after', tag, w, false); await again('restart', tag, w, P); await kill()
}
// one unsaved file open in two workspaces of the same host, then one of the tabs is closed
export async function shared(tag, w) {
  const P = await begin(tag, w), L = P[0][2], O = P[1][2]; await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(8000); const b = await step('open ord', () => openIt(O)); await step('the main checkout file in ord too', () => js(`await g().openFile({filePath:A.f,relativePath:'a.txt',worktreeId:A.id,language:'plaintext',mode:'edit'});await zz(3000);return g().openFiles.filter(f=>f.filePath===A.f).map(f=>[f.worktreeId.replace(/^.*?::/,''),f.id.slice(-70),f.isDirty])`, { f: L + '/a.txt', id: b.id })); log('shows ' + JSON.stringify(await text())); await dump('open in both', tag, w)
  await step('open main checkout', () => openIt(L)); log('close its tab there: ' + await q.click(CLOSE)); await q.sleep(2000); log('asks ' + JSON.stringify(await dialogs())); await q.shot(tag + '-close'); if ((await dialogs()).length) log("Don't Save: " + await dont()); await q.sleep(8000); await dump('one tab closed', tag, w); await openTabs(O, tag); await kill(); await again('restart', tag, w, P); await kill()
}
// the server is killed as the commit is asked for: nothing may arrive on the host, and the project here keeps its text
export async function failed(tag, w) {
  const P = await begin(tag, w), G = spawn('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', 'bash'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); G.stdout.on('data', (d) => log(`server: ${String(d).trim()}`)); G.stdin.write('echo ready\n'); await q.sleep(2500); await watchSteps(); const done = q.moveAll('qarun').catch(String), W = await q.win(); let hit = false
  for (const t = Date.now(); Date.now() - t < 90000 && !hit; await q.sleep(5)) hit = (await Promise.race([W.raw(`window.__ed.some(x=>/^switching/.test(x))`).catch(() => false), q.sleep(1000)])) === true
  G.stdin.write('pkill -9 -f [o]rcad; echo "killed $(date +%T.%N)"\n'); W.close(); log('commit step seen: ' + hit + ', result ' + JSON.stringify(await done).slice(0, 1500)); log('steps ' + JSON.stringify(await js('return window.__ed??"window reloaded"'))); G.stdin.end(); await q.sleep(10000); await dump('after the failed commit', tag, w)
  log('PROJECTS ' + JSON.stringify(await js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`))); await q.leaveSettings(); const here = await js(`return Object.values(g().worktreesByRepo).flat().some(w=>w.path===A.p)`, { p: P[0][1] }); for (const [, a, l] of P) await openTabs(here ? a : l, tag); await dump('tabs opened', tag, w); await kill(); await again('restart', tag, w, P); await kill()
}
// after a move the profile is opened in v1.4.322, then here again
export async function back(tag, w) {
  const NEW = q.root, use = (r) => { q.setRoot(r); log(`== build ${q.sh('git', ['-C', r, 'rev-parse', 'HEAD'])}`) }, P = await begin(tag, w); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(8000); await dump('after the move', tag, w); await kill(8000)
  use('D:\\a\\v322'); await again('v1.4.322', tag, w, P); await kill(8000); use(NEW); await again('the build under test again', tag, w, P); await kill()
}
// the host's server is held for `hold` seconds each time it should answer after a reload or start: a host that is slow to connect
export async function slow(tag, w, hold = 25) {
  const P = await begin(tag, w), L = P[0][2], G = spawn('wsl.exe', ['-d', 'qarun', '-u', 'u', '--', 'bash'], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }); G.stdout.on('data', (d) => log(`server: ${String(d).trim()}`)); G.stdin.on('error', () => {})
  const held = () => { G.stdin.write(`e=$(($(date +%s)+${hold})); while [ $(date +%s) -lt $e ]; do pkill -STOP -f [o]rcad; sleep 0.1; done; echo "held until $(date +%T), $(pgrep -cf [o]rcad) processes"; pkill -CONT -f [o]rcad\n`) }
  const look = async (t) => { const s = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.distro+'='+x.state)`).catch(String); log(`${t}, host ${JSON.stringify(await s())}`); await openIt(L).catch(() => {}); log(`tab ${await q.click(TAB)}`); await q.sleep(1000); log(`${t}, while slow: ${JSON.stringify(await text())} drafts ${JSON.stringify(await js(`return Object.values(g().editorDrafts||{})`))}, host ${JSON.stringify(await s())}`); await q.sleep(hold * 1000); log(`${t}, host ${JSON.stringify(await s())}`); await dump(t + ', host answered', tag, w); await openTabs(L, tag) }
  await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await step('type in the moved tab', async () => { await openIt(L); const c = [await q.click(TAB)]; await q.sleep(1500); c.push(await q.click(q.rect(VIEW))); await q.type('NEWER '); return [c, await text()] }); await q.sleep(6000)
  held(); await js(`setTimeout(()=>location.reload(),200);return 1`); await q.sleep(9000); await look('window reloaded')
  await kill(); held(); await step('restart', () => q.startApp(tag, off)); await look('restarted')
  await openIt(L); await q.click(TAB); log('close: ' + await q.click(CLOSE)); await q.sleep(2000); log('asks ' + JSON.stringify(await dialogs())); log("Don't Save: " + await dont()); await q.sleep(6000)
  for (const t of ['restarted after the discard', 'restarted once more']) { await kill(); held(); await step('restart', () => q.startApp(tag, off)); await look(t) } G.stdin.end(); await kill()
}
// goes to another workspace, clicks its visible editor and types: does the text land in that file? before a move, after one, and after a restart
export async function switching(tag, w) {
  const P = await begin(tag, w), all = () => js(`return Object.entries(g().editorDrafts||{}).filter(([k])=>k.includes(A.w)||decodeURIComponent(k).includes(A.w)).map(([k,v])=>[decodeURIComponent(k).slice(-34),v])`, { w }); let n = 0
  const go = async (t, p) => { await openIt(p); log(`tab ${await q.click(TAB)}`); await q.sleep(2500); const W = await q.win(), k = ++n; log(`${t}: click ${await q.click(q.rect(VIEW))}`); const f = [await focused()]; for (const c of `K${k} `) await W.down(c); await q.sleep(600); f.push(await focused()); await q.type(`I${k} `); f.push(await focused()); W.close(); log(`${t}: visible ${JSON.stringify(await text())}`); log(`${t}: focus ${JSON.stringify(f)}`); log(`${t}: drafts ${JSON.stringify(await all())}`); await q.shot(`${tag}-${k}`) }
  await go('before the move, main checkout', P[0][1]); await go('before the move, ord', P[1][1]); await step('move', () => q.moveAll('qarun'), 1500); await q.leaveSettings(); await q.sleep(6000)
  await go('after the move, main checkout', P[0][2]); await go('after the move, ord', P[1][2]); await go('after the move, main checkout again', P[0][2]); await kill(8000); await step('restart', () => q.startApp(tag, off)); await q.sleep(10000); await go('after a restart, main checkout', P[0][2]); await go('after a restart, ord', P[1][2]); await kill()
}
const EXTRA = { switching, slow, early, shared, failed, back }
const wrap = async (n, f) => { try { await f() } catch (e) { log(`CASE ${n} THREW ${e.stack}`); try { await q.killApp() } catch {} } }
export async function run(...cases) { app(); let i = 0; for (const [n, ...a] of cases) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; await wrap(n, () => EXTRA[n] ? EXTRA[n]('ed' + id, 'e' + id, ...a) : n === 'known' ? known('ed' + id, 'e' + id, ...a) : n === 'fresh' ? fresh('ed' + id, 'e' + id) : n === 'again' ? again2('ed' + id, 'e' + id, ...a) : n === 'late' ? late('ed' + id, 'e' + id) : crash('ed' + id, 'e' + id, ...a)) } process.exit(0) }
