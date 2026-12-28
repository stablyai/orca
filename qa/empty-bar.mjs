// #90117 / #90076: the tab bar and + of a workspace without tabs, while its host connects. Idle time of the WSL host shortened to 90 s by the test variable; read from the page, not only from the store
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { cases, verdict } from './mv.mjs'
import { server } from './idle-host.mjs'
import { newTerminal, wide } from './new-tab.mjs'
const { log, js, sleep, step } = q, D = 'qarun', ENV = { ORCA_WSL_MOVE_AUTO: '0', ORCA_E2E_ORCAD_IDLE_TIMEOUT_MS: '90000' }, J = (x, n = 1500) => (JSON.stringify(x) ?? 'undefined').slice(0, n)
const OTHER = 'C:\\qabar\\other', EMPTY = 'C:\\qabar\\empty', norm = (p) => p.replaceAll('\\', '/').toLowerCase(), up = () => q.running().split(',').includes(D), gone = (v) => /no server|distro stopped/.test(v)
/** what is drawn: + buttons a mouse can reach, group bodies of the open workspace, tabs in the strip */
const SEE = `const see=()=>{const s=g(),id=s.activeWorktreeId,shown=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0},reach=e=>{const r=e.getBoundingClientRect(),h=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!h&&(e.contains(h)||h.contains(e))};return {at:Object.values(s.worktreesByRepo).flat().find(w=>w.id===id)?.path??id,plus:[...document.querySelectorAll('button[aria-label="New tab"]')].filter(e=>shown(e)&&reach(e)).length,groups:[...document.querySelectorAll('[data-tab-group-body-id]')].filter(e=>e.dataset.worktreeId===id&&shown(e)).length,tabs:[...document.querySelectorAll('[data-tab-id]')].filter(shown).length}};`
const WATCH = `${SEE}if(!window.__bar){const o=window.__bar={log:[],last:'',host:''};const look=()=>{const v=see(),s=JSON.stringify(v);if(s!==o.last){o.last=s;o.log.push([Date.now(),v])}};new MutationObserver(look).observe(document.body,{subtree:true,childList:true,attributes:true});setInterval(look,200);setInterval(async()=>{const s=(await window.api.runtimeEnvironments.wslHosts.getStatuses().catch(()=>[])).map(x=>x.state).join();if(s!==o.host){o.host=s;o.log.push([Date.now(),'host '+s])}},300)}`
const look = async (t) => { const v = await js(`${WATCH};const s=g(),id=s.activeWorktreeId;return {...see(),store:{groups:(s.groupsByWorktree[id]||[]).length,tabs:(s.unifiedTabsByWorktree[id]||[]).length,layout:!!s.layoutByWorktree[id]}}`); log(`SEEN ${t}: ${J(v)} ${await q.shot(t.replace(/\W+/g, '-')).catch(String)}`); return v }
const changes = async (from) => (await js(`return window.__bar?.log??[]`)).filter(([t]) => t >= from).map(([t, v]) => [Math.round((t - from) / 100) / 10, v])
const tip = async () => { for (let i = 0; i < 3; i++) { if (!/clicked/.test(String(await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.offsetParent&&/^Got it$/.test(b.innerText.trim()))`))))) return; await sleep(900) } }
/** a click on the workspace's card in the sidebar */
const card = async (path, wait = 4000) => { await tip(); const c = await q.click(q.rect(`(()=>{const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===${JSON.stringify(norm(path))});return [...document.querySelectorAll('[data-worktree-id]')].find(e=>e.dataset.worktreeId===w?.id&&!e.closest('[data-tab-group-body-id]')&&e.getClientRects().length)})()`)); await sleep(wait); return `${path} ${c}` }
const on = (v, path) => norm(v.at ?? '') === norm(path)
async function closeAll(path) {
  log('open ' + await card(path, 9000)); const said = []; for (let i = 0; i < 8; i++) { if (!await js(`return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).length`)) break; said.push(await q.click(q.rect(`[...document.querySelectorAll('[data-tab-close-button]')].reverse().find(e=>{const r=e.getBoundingClientRect();return r.width&&e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})`))); await sleep(2000); const d = await q.click(q.rect(`[...document.querySelectorAll('[role=dialog] button,[role=alertdialog] button')].find(b=>/^(Close|Close tab|Close Terminal)$/i.test(b.innerText.trim()))`)); if (/clicked/.test(d)) said.push('confirmed'); await sleep(1500) }
  log(`tabs closed by hand: ${J(said)}`); await sleep(3000); return look(`${path.split(/[\\/]/).pop()} just emptied`) }
const ready = async (s = 90) => { for (let i = 0; i < s; i++) { if (/ready/.test(J(await js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>x.state)`)))) return true; await sleep(1000) } return false }
const start = async (tag) => { await step('start app', () => q.startApp(tag, ENV)); await wide(); await js(`${WATCH};return 1`) }, quit = async () => { await step('quit', () => q.quitApp()); await q.killApp().catch(() => '') }
const press = async (key, vk) => { const w = await q.win(); await w.press(key, vk); w.close() }
/** the terminal in front writes a file into its workspace */
async function usable(dir, wslSide) { for (let i = 0; i < 4; i++) { const f = `typed-${Date.now().toString(36)}.txt`; const t = await js(`const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return !!t`); if (t) { await q.type(`echo ok > ${f}`); await press('Enter', 13); await sleep(4000); if (wslSide ? /yes/.test(q.wsl('-d', D, '-u', 'u', '--', 'sh', '-c', `test -s ${dir}/${f} && echo yes`)) : existsSync(join(dir, f))) return true } await sleep(5000) } return false }
const one = (v) => v.tabs === 1 && v.groups === 1 && v.store.tabs === 1 && v.store.groups === 1
/** + on the empty workspace, then away and back, then a restart of Orca */
async function plus(n, path, dir, wslSide, tag) {
  const before = await look(`${n} before +`); if (!before.plus) { verdict(`${n}: + makes one usable terminal`, false, { why: 'no + to press', before }); return }
  const made = await newTerminal(n), v = await look(`${n} after +`), works = await usable(dir, wslSide); verdict(`${n}: + makes exactly one tab in one group, terminal usable`, !!made && one(v) && works, { made: !!made, works, ...v })
  await card(OTHER); log(await card(path, 6000)); const back = await look(`${n} away and back`); verdict(`${n}: still one tab in one group after switching away and back`, on(back, path) ? one(back) : null, back)
  await quit(); await start(tag); await sleep(5000); log(await card(path, 5000)); if (wslSide && !await ready()) return verdict(`${n}: still one tab in one group after a restart of Orca`, null, 'host not ready'); await sleep(12000); const again = await look(`${n} after a restart`), still = await usable(dir, wslSide); verdict(`${n}: still one tab in one group after a restart of Orca, terminal usable`, on(again, path) ? one(again) && still : null, { still, ...again }) }
async function go(B) {
  app(); const w = 'eb' + Date.now().toString(36).slice(-4), P = `/home/u/${w}/cw`, NEVER = `/home/u/${w}/ok`, tag = w; q.buildAgent()
  for (const p of [OTHER, EMPTY]) { q.sh('git', ['init', '-q', '-b', 'main', p]); q.sh('git', ['-C', p, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base']) }
  const add = (p, host) => js(`const r=await g().addRepoPath(A.p,'git',A.h?{runtimeEnvironmentId:A.h}:undefined);await zz(4000);return r&&[r.path,r.executionHostId]`, { p, h: host })
  await start(tag); await step('settings', q.basics); for (const p of [OTHER, EMPTY]) await step('project ' + p, () => add(p))

  const c0 = await closeAll(EMPTY); log(await card(OTHER)); const ct = Date.now(); log(await card(EMPTY, 20000)); const c1 = await look('C selected again'); log('C changes ' + J(await changes(ct))); verdict(`C, ${B}: empty workspace on the PC keeps the bar and + when it is selected`, on(c1, EMPTY) && !c1.tabs ? c1.plus > 0 : null, { emptied: c0.plus, ...c1 })
  await quit(); await start(tag); await sleep(15000); const c2 = await look('C after a restart'); verdict(`C, ${B}: and after a restart of Orca with it on screen`, on(c2, EMPTY) && !c2.tabs ? c2.plus > 0 : null, c2); if (!c2.plus) { await card(OTHER); await card(EMPTY) } await plus(`C, ${B}`, EMPTY, EMPTY, false, tag); await card(OTHER)

  q.hold(D); log(q.guest(D, 'guest-811.sh', w, 'unused' + w, '', '')); await step('add host', () => q.addHost(D), 300); await q.leaveSettings().catch(() => ''); await step('project on the host', () => add(P, 'wsl:qarun')); await step('second project, never opened', () => add(NEVER, 'wsl:qarun'))
  const never = () => js(`const all=Object.values(g().worktreesByRepo).flat(),w=all.find(w=>w.path===A.p);return w?{groups:(g().groupsByWorktree[w.id]||[]).length,layout:!!g().layoutByWorktree[w.id],tabs:(g().unifiedTabsByWorktree[w.id]||[]).length,active:g().activeWorktreeId===w.id}:null`, { p: NEVER }), n0 = await never(); log('never opened, at first ' + J(n0))
  const idle = async (t) => { log(await card(OTHER)); const t0 = Date.now(); let v; while (Date.now() - t0 < 420000) { v = server(); if (gone(v)) break; await sleep(4000) } await sleep(15000); v = server(); log(`${t}: ${gone(v) ? 'the host stopped as idle' : 'THE HOST DID NOT STOP'} after ${Math.round((Date.now() - t0) / 1000)} s, ${v}, distro running ${up()}`); return gone(v) }
  const click = async (t) => { const at = Date.now(); log(`${t}: click ${await card(P, 0)}`); const ok = await ready(120); await sleep(15000); const v = await look(t); log(`${t}: seconds after the click ${J(await changes(at), 3500)}`); return { ok, v } }

  const a0 = await closeAll(P); if (!a0.plus || a0.tabs) log('SETUP: the emptied workspace has no bar already'); const rested = await idle('A'), a = await click('A host connected after the click')
  verdict(`A, ${B}: the empty workspace keeps its bar and + once the host has connected`, rested && a.ok && a0.plus && on(a.v, P) && !a.v.tabs ? a.v.plus > 0 : null, { rested, connected: a.ok, before: a0.plus, ...a.v })

  log(await card(OTHER)); log(await card(P, 6000)); const d0 = await look('D before the host restarts'), pid = server(), dt = Date.now(); log(`D: server ${pid} ended ` + q.wsl('-d', D, '-u', 'root', '--', 'kill', '-TERM', ...pid.split(' ').filter((x) => /^\d+$/.test(x))))
  let now, byItself = false; for (let i = 0; i < 40; i++) { await sleep(2000); now = server(); if (!gone(now) && now !== pid) { byItself = true; break } } if (!byItself) log('D: no new server in 80 s, so ' + await card(P, 0)); const dOk = await ready(120); await sleep(15000); now = server(); const d = await look('D after the host restarted'); log(`D: new server ${now}, by itself ${byItself}; seconds ${J(await changes(dt), 3500)}`)
  verdict(`D, ${B}: the bar stays when the host restarts with the empty workspace on screen`, d0.plus && dOk && !gone(now) && now !== pid && on(d, P) && !d.tabs ? d.plus > 0 : null, { before: d0.plus, byItself, ...d })

  const rest2 = await idle('E'); const quiet = async (t, s) => { let ran = null; for (const t0 = Date.now(); Date.now() - t0 < s * 1000; await sleep(700)) { if (up()) ran ??= Math.round((Date.now() - t0) / 1000); if (Math.random() < 0.1) await js(`window.dispatchEvent(new Event('focus'));return 1`) } log(`${t}: the distro ${ran === null ? `stayed stopped for ${s} s` : `RAN after ${ran} s`}`); return ran }
  q.wsl('--terminate', D); await sleep(3000); const down = !up(), q1 = await quiet('E, Orca open on another workspace', 75); await quit(); if (up()) q.wsl('--terminate', D); await sleep(4000); const down2 = !up(); await start(tag); const q2 = await quiet('E, Orca started again', 75), n1 = await never()
  verdict(`E, ${B}: nothing starts the distro before the click`, rest2 && down && down2 ? q1 === null && q2 === null : null, { rest2, down, down2, q1, q2 })
  const e = await click('E distro and host started by the click'); verdict(`E, ${B}: the click starts the distro, and the empty workspace keeps its bar and +`, e.ok && on(e.v, P) && !e.v.tabs ? e.v.plus > 0 : null, e.v)
  const n2 = await never(); verdict(`E, ${B}: a workspace never selected has no group`, n0 && !n0.active && n2 && !n2.active ? [n0, n1, n2].every((x) => !x || (!x.groups && !x.layout)) : null, { n0, n1, n2 })
  await plus(`B, ${B}`, P, P, true, tag) }
export const runBar = (b) => cases(['Tab bar of an empty workspace', () => go(b)])

/* ---- repeat of A, B, C and E ---- */
const statuses = () => js(`return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).map(x=>[x.state,x.detail])`).catch(String)
/** + and the terminal icon by mouse; milliseconds from the click on the icon to the drawn tab, and until a typed command wrote its file */
async function timed(n, path, dir, wslSide) {
  const before = await look(`${n} before +`); if (!before.plus || before.tabs) { verdict(`${n}: the first + makes one usable terminal`, before.plus ? null : false, { why: before.plus ? 'not empty' : 'no + to press', before }); return false }
  const p0 = Date.now(), c1 = await q.click(q.rect(`[...document.querySelectorAll('button[aria-label="New tab"]')].find(e=>e.getClientRects().length)`)), icon = `[...document.querySelectorAll('button[data-create-row-item="terminal"]')].find(e=>e.getClientRects().length)`
  let c2 = ''; for (let i = 0; i < 40 && !/clicked/.test(c2); i++) { await sleep(150); c2 = await q.click(q.rect(icon)) } const t0 = Date.now(); let tab = null, term = null, use = null, typed = 0, tries = 0, f = ''
  while (Date.now() - t0 < 90000 && use === null) {
    const s = await js(`${SEE}const t=[...document.querySelectorAll('.xterm-helper-textarea')].find(e=>e.closest('.xterm')?.offsetParent);t?.focus();return {tabs:see().tabs,term:!!t}`), now = Date.now(); if (s.tabs) tab ??= now - t0; if (s.term) term ??= now - t0
    if (s.term && now - typed > 8000) { f = `plus-${now.toString(36)}.txt`; const w = await q.win(); await w.send('Input.insertText', { text: `echo ok > ${f}` }); await w.press('Enter', 13); w.close(); typed = Date.now(); tries++ }
    if (typed && (wslSide ? up() && /yes/.test(q.wsl('-d', D, '-u', 'u', '--', 'sh', '-c', `test -s ${dir}/${f} && echo yes`)) : existsSync(join(dir, f)))) use = Date.now() - t0; else await sleep(200) }
  await sleep(12000); const v = await look(`${n} after +`); log(`${n}: + ${c1}, terminal icon ${c2} ${t0 - p0} ms later. TIME from the icon: tab drawn ${tab} ms, terminal drawn ${term} ms, command worked ${use} ms, typed ${tries} time(s)`); verdict(`${n}: the first + makes exactly one tab in one group, terminal usable`, on(v, path) ? one(v) && use !== null : null, { tab, term, usable: use, tries, ...v }); return one(v) && use !== null }
async function stays(n, path, dir, wslSide, tag) {
  log(await card(OTHER)); log(await card(path, 6000)); const b = await look(`${n} away and back`); verdict(`${n}: still one tab in one group after switching away and back`, on(b, path) ? one(b) : null, b)
  await quit(); await start(tag); await sleep(4000); log(await card(path, 5000)); const ok = !wslSide || await ready(); await sleep(12000); const r = await look(`${n} after a restart`), u = await usable(dir, wslSide); verdict(`${n}: still one tab in one group after a restart of Orca, terminal usable`, ok && on(r, path) ? one(r) && u : null, { usable: u, ...r }) }
/** the workspace without tabs on screen, opened without the click that asks for a new terminal */
const passive = (path) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path.replace(/\\\\/g,'/').toLowerCase()===A.p);g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(6000);return w.path`, { p: norm(path) })
const down = async () => { for (let i = 0; i < 5; i++) { q.wsl('--terminate', D); await sleep(4000); if (!up()) return true } return false }
async function again(B) {
  app(); const w = 'ea' + Date.now().toString(36).slice(-4), P = `/home/u/${w}/cw`, NEVER = `/home/u/${w}/ok`, tag = w; q.buildAgent()
  for (const p of [OTHER, EMPTY]) { q.sh('git', ['init', '-q', '-b', 'main', p]); q.sh('git', ['-C', p, '-c', 'user.name=qa', '-c', 'user.email=qa@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'base']) }
  const add = (p, host) => js(`const r=await g().addRepoPath(A.p,'git',A.h?{runtimeEnvironmentId:A.h}:undefined);await zz(4000);return r&&[r.path,r.executionHostId]`, { p, h: host })
  await start(tag); await step('settings', q.basics); for (const p of [OTHER, EMPTY]) await step('project ' + p, () => add(p))

  await closeAll(EMPTY); log(await card(OTHER)); log(await card(EMPTY, 9000)); const own = await look('C emptied, then clicked'); log(`LOOK C, ${B}: a click on the emptied workspace on the PC ${own.tabs ? `opens ${own.tabs} new terminal by itself` : 'leaves it empty'}`)
  await closeAll(EMPTY); log(await card(OTHER)); const ct = Date.now(); log('opened without a new terminal ' + await passive(EMPTY)); await sleep(9000); const c1 = await look('C empty on screen'); log('C seconds ' + J(await changes(ct))); verdict(`C, ${B}: the empty workspace on the PC keeps its bar and +`, on(c1, EMPTY) && !c1.tabs ? c1.plus > 0 : null, c1)
  await quit(); await start(tag); await sleep(12000); const c2 = await look('C after a restart'); log('C after a restart, seconds ' + J(await changes(0))); verdict(`C, ${B}: and after a restart of Orca with it on screen`, on(c2, EMPTY) && !c2.tabs ? c2.plus > 0 : null, c2)
  if (!c2.plus || c2.tabs) { if (c2.tabs) await closeAll(EMPTY); await card(OTHER); log('for the +, opened again ' + await passive(EMPTY)) } if (await timed(`C, ${B}`, EMPTY, EMPTY, false)) await stays(`C, ${B}`, EMPTY, EMPTY, false, tag); await card(OTHER)

  q.hold(D); log(q.guest(D, 'guest-811.sh', w, 'unused' + w, '', '')); await step('add host', () => q.addHost(D), 300); await q.leaveSettings().catch(() => ''); await step('project on the host', () => add(P, 'wsl:qarun')); await step('second project, never opened', () => add(NEVER, 'wsl:qarun'))
  const never = () => js(`const all=Object.values(g().worktreesByRepo).flat(),w=all.find(w=>w.path===A.p);return w?{groups:(g().groupsByWorktree[w.id]||[]).length,layout:!!g().layoutByWorktree[w.id],tabs:(g().unifiedTabsByWorktree[w.id]||[]).length,active:g().activeWorktreeId===w.id}:null`, { p: NEVER }), n0 = await never()

  await closeAll(P); log(await card(OTHER)); log(await card(P, 6000)); const a0 = await look('A empty, host connected, before the idle stop'); log(await card(OTHER)); const t = Date.now(); let v; while (Date.now() - t < 420000) { v = server(); if (gone(v)) break; await sleep(4000) } await sleep(15000); v = server(); const s0 = await statuses(); log(`A: server ${v} after ${Math.round((Date.now() - t) / 1000)} s, Orca says ${J(s0)}`)
  const at = Date.now(); log('A: ' + await card(P, 0)); let sv = '', seen = null; for (let i = 0; i < 60; i++) { sv = server(); if (!gone(sv)) { seen = Date.now() - at; break } await sleep(500) } const conn = await ready(60); await sleep(20000); const files = await js(`return [...document.querySelectorAll('[role=treeitem]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.trim()).slice(0,6)`), a = await look('A 20 s after the host connected')
  log(`A: new server ${sv} seen ${seen} ms after the click, Orca says ${J(await statuses())}, file list ${J(files)}; seconds after the click ${J(await changes(at), 3500)}`); verdict(`A, ${B}: the empty workspace keeps its bar and + once the host has connected`, gone(v) && seen !== null && conn && a0.plus && !a0.tabs && on(a, P) && !a.tabs ? a.plus > 0 : null, { before: a0.plus, server: seen, connected: conn, ...a })

  let b = `B host connected, ${B}`; if (!a.plus) { await timed(b, P, P, true); log(await card(OTHER)); log(await card(P, 6000)); b = `B selected again, ${B}` } if (await timed(b, P, P, true)) await stays(b, P, P, true, tag)

  await closeAll(P); log(await card(OTHER)); await quit(); const off = await down(); await start(tag); await sleep(20000); const still = !up(), n1 = await never(), et = Date.now(); log('E: ' + await card(P, 8000)); const e0 = await look('E distro stopped, clicked'), afterClick = up(); const st = await q.click(q.rect(`[...document.querySelectorAll('button')].filter(e=>e.getClientRects().length&&e.innerText.trim()==='Start').sort((a,b)=>b.getBoundingClientRect().y-a.getBoundingClientRect().y)[0]`)); log(`E: a click on the workspace starts the distro: ${afterClick}; Start ${st}`)
  const eOk = await ready(120); await sleep(20000); const e = await look('E host started'), n2 = await never(); log(`E seconds after the click ${J(await changes(et), 3500)}`); verdict(`E, ${B}: distro stopped before; after Start the empty workspace keeps its bar and +`, off && still && eOk && on(e, P) && !e.tabs ? e.plus > 0 : null, { off, still, eOk, before: e0.plus, ...e }); verdict(`E, ${B}: a workspace never selected has no group`, n0 && !n0.active && n2 && !n2.active ? [n0, n1, n2].every((x) => !x || (!x.groups && !x.layout)) : null, { n0, n1, n2 })

  log(await card(OTHER)); await quit(); const off2 = await down(); await start(tag); await sleep(8000); log(await card(P, 6000)); log(`B distro stopped: off ${off2}, still stopped ${!up()}`); await timed(`B distro stopped, ${B}`, P, P, true) }
export const runAgain = (b) => cases(['Tab bar of an empty workspace, repeat', () => again(b)])
