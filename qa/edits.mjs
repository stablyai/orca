// #81269: unsaved edits made before a move, with everything its author asked to save at each step
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt, saved, text } from './drafts.mjs'
import { asPrerelease } from './released.mjs'
import { readFileSync } from 'node:fs'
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
export async function late(tag, w) {
  const P = await begin(tag, w); await step('move', () => q.moveAll('qarun'), 2500); await q.leaveSettings(); await q.sleep(6000); const L = P[0][2]
  await openTabs(L, tag); await step('type in the moved tab', async () => { const c = await q.click(q.rect(VIEW)); await q.type('NEWER '); return [c, await text()] }); await dump('typed after the move', tag, w); await kill(8000)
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
const wrap = async (n, f) => { try { await f() } catch (e) { log(`CASE ${n} THREW ${e.stack}`); try { await q.killApp() } catch {} } }
export async function run(...cases) { app(); let i = 0; for (const [n, ...a] of cases) { const id = `${++i}${Date.now().toString(36).slice(-4)}`; await wrap(n, () => n === 'known' ? known('ed' + id, 'e' + id, ...a) : n === 'fresh' ? fresh('ed' + id, 'e' + id) : n === 'again' ? again2('ed' + id, 'e' + id, ...a) : n === 'late' ? late('ed' + id, 'e' + id) : crash('ed' + id, 'e' + id, ...a)) } process.exit(0) }
