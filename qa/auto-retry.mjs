// #91442: Orca's own move checks once more when the server drops a call of the check or the window does not answer
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { answers, terminal } from './bridge-drop.mjs'
import { verdict } from './mv.mjs'
import { asPrerelease, moveRecords, presence } from './released.mjs'
const { step, log, js, sleep } = q, D = 'qarun', J = (x, n = 1500) => String(JSON.stringify(x)).slice(0, n), up = () => q.running().split(',').includes(D)
const lines = (f) => (existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean) : []), U = (w, n) => `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\${n}`, H = (w, n) => `/home/u/${w}/${n}`
const paths = () => js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`), tabs = () => js(`return Object.fromEntries(Object.entries(g().unifiedTabsByWorktree).filter(([k,v])=>v.length).map(([k,v])=>[k.replace(/^.*?::/,''),v.map(t=>t.contentType+':'+t.label)]))`)
const chatShown = (p) => js(`const w=Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p);if(!w)return 'NO WORKSPACE';g().setActiveView('terminal');g().setActiveWorktree(w.id);await zz(3000);const t=(g().unifiedTabsByWorktree[w.id]||[]).find(t=>t.contentType==='agent-session');if(!t)return 'NO CHAT TAB';g().activateTab?.(t.id);await zz(6000);return {tab:t.label,shows:(document.body.innerText.match(/(turn-1 kept|Finished turn-1[^\\n]*)/g)||[]).slice(0,4),composer:!!composer()}`, { p })
async function one(name, { arm = null, loseQuestion = false, wantMove = true, ms = 240000 }) {
  const id = 'ar' + Date.now().toString(36).slice(-5), cut = join(q.out, `cut-${id}`), trace = join(q.out, `trace-${id}.jsonl`), off = { ORCA_WSL_MOVE_AUTO: '0' }, on = { ORCA_QA_WSL_AUTO_MOVE_STAGE2: 'on', QA_PRELOAD: join(q.here, 'preview-cut.cjs'), QA_CUT: cut, QA_TRACE: trace }
  log(`##### ${name}`); q.hold(D); log(q.guest(D, 'guest-811.sh', id, 'unused' + id, '', '').slice(0, 200)); await step('start app', () => q.startApp(id, off)); await step('settings', q.basics)
  const ok = await step('project with a chat', () => q.addProject(U(id, 'ok'), 'git')); await q.openWorkspace(ok.id); log('chat ' + J(await q.newChat('turn-1 kept'), 400)); await sleep(6000)
  await step('project with a terminal', () => js(`const r=await g().addRepoPath(A.p,'git');await zz(4000);return g().worktreesByRepo[r.id].map(w=>w.path)`, { p: U(id, 'cw') })); await openIt(U(id, 'cw')); await terminal(); log('terminal answers before ' + J(await answers().catch(String)))
  log('host ' + J(await q.addHost(D), 500)); await openIt(U(id, 'cw')); log('chat before ' + J(await chatShown(U(id, 'ok')))); const before = await tabs(); log('tabs before ' + J(before)); await q.setBridge(false); await step('quit', () => q.quitApp())
  if (arm) writeFileSync(cut, JSON.stringify({ what: arm, distro: D })); await step('start again, automatic moves allowed', () => q.startApp(id, on)); await sleep(6000)
  if (loseQuestion) log('the first question to the window gets lost ' + J(await q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[0].webContents,real=w.send.bind(w);globalThis.qaAsked=[];w.send=(c,...a)=>{if(c==='wslMoveOrchestrator:requestSleptPanes'){globalThis.qaAsked.push(Date.now());if(globalThis.qaAsked.length===1)return}return real(c,...a)};return 'on'`)))
  await q.setBridge(true); const t0 = Date.now(), clog = () => lines(cut + '.log').map((l) => JSON.parse(l)); let moved = null, hit = null, again = 0, woke = null
  while (Date.now() - t0 < ms && moved === null) {
    await sleep(1500); const s = clog(), h = s.find((x) => x.cut || x.stopped !== undefined); if (h && !hit) { hit = h; log(`the check was hit ${h.t - t0} ms after the setting: ${J(h)}`) } if (hit && arm === 'stop' && up() && Date.now() - hit.t > 3000) woke ??= Date.now() - hit.t
    try { if ((await paths()).includes(H(id, 'cw'))) moved = Date.now() - t0 } catch {} const opens = [60000, 120000]; if (moved === null && !hit && again < 2 && Date.now() - t0 > opens[again]) { again++; log('opens the project again'); await openIt(U(id, 'cw')).catch(() => '') }
    if (hit && arm === 'stop' && Date.now() - hit.t > 150000) break
  }
  const asked = loseQuestion ? await q.mainJs('return globalThis.qaAsked').catch(String) : null; await sleep(12000); for (const x of clog().slice(0, 14)) log(`CHECK +${x.t - t0} ms ${J({ ...x, t: undefined, s: undefined })}\n${(x.s ?? '').split('\n').slice(0, 8).join('\n')}`)
  const said = readdirSync(q.out).filter((f) => f.startsWith('app-' + id)).flatMap((f) => lines(join(q.out, f))).filter((l) => /wsl-move|dropped the preview|preview/i.test(l)).slice(-12).map((l) => l.slice(0, 400)), retried = said.some((l) => /retrying once/.test(l)); log('APP LOG\n' + said.join('\n')); log('MOVE RECORDS\n' + moveRecords(id))
  const rec = q.stateFiles(id).filter((f) => /wsl-move-orchestrator\.json$/.test(f)).map((f) => readFileSync(f, 'utf8').slice(0, 1500)); log('ORCHESTRATOR ' + rec.join('\n')); await q.shot(name.replace(/\W+/g, '-')); const o = { hitAfterMs: hit && hit.t - t0, movedAfterMs: moved, afterTheHitMs: hit && moved !== null ? moved - (hit.t - t0) : null, retried, asked: Array.isArray(asked) ? asked.map((t) => t - t0) : asked }
  const happened = arm ? hit !== null : loseQuestion ? Array.isArray(asked) && asked.length > 0 : true
  if (wantMove) {
    verdict(`${name}: Orca's own move finishes`, !happened ? null : moved !== null, o)
    if (moved !== null) { const all = await paths(); verdict(`${name}: both projects are on the host`, all.includes(H(id, 'cw')) && all.includes(H(id, 'ok')), all); log('tabs after ' + J(await tabs())); await openIt(H(id, 'cw')); await terminal(); const a = await answers().catch(String); await q.shot(name.replace(/\W+/g, '-') + '-terminal'); verdict(`${name}: the terminal is there and works`, typeof a === 'boolean' ? a : null, a); const c = await chatShown(H(id, 'ok')); await q.shot(name.replace(/\W+/g, '-') + '-chat'); verdict(`${name}: the chat is there with its text`, typeof c === 'object' && c.shows.length > 0, c) }
  } else {
    const all = await paths(); verdict(`${name}: nothing starts the distro`, !happened ? null : woke === null, { ...o, wokeAfterMs: woke, runs: up() }); if (woke !== null || up()) for (const x of lines(trace).map((l) => JSON.parse(l)).filter((x) => hit && x.t > hit.t && x.k !== 'loaded').slice(0, 4)) log(`CALL +${x.t - hit.t} ms ${x.k} ${x.a.slice(0, 240)}\n${x.s.split('\n').slice(0, 9).join('\n')}`)
    verdict(`${name}: nothing moved`, !happened ? null : moved === null && all.includes(U(id, 'cw')) && all.includes(U(id, 'ok')), all); log('user there ' + J(await presence(true))); log('state files about a pause ' + J(q.stateFiles(id).filter((f) => /cutover|quiesc|pause|move/i.test(f)).map((f) => f.split(/[\\/]/).slice(-2).join('/'))))
    q.hold(D); await sleep(8000); await openIt(U(id, 'cw')); const start = await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^(Start|Retry|Restart)/.test(b.innerText.trim()))`)).catch(String); await sleep(12000); await terminal(); const a = await answers().catch(String); await q.shot(name.replace(/\W+/g, '-') + '-terminal'); verdict(`${name}: with the distro started again the terminal takes input`, typeof a === 'boolean' ? a : null, { start, a }); log('chat after ' + J(await chatShown(U(id, 'ok'))))
  }
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => '')
}
const CASES = { normal: () => one('1 normal automatic move', {}), cut: () => one('2 the connection is cut once during the check', { arm: 'cut' }), stop: () => one('3 the distro is stopped during the check', { arm: 'stop', wantMove: false, ms: 420000 }), window: () => one("4 the window's first question gets lost", { loseQuestion: true }) }
export async function run(...names) { app(); asPrerelease(); log('stand-in agent ' + q.buildAgent()); for (const n of names) try { await CASES[n]() } catch (e) { verdict(n, null, String(e.stack).slice(0, 700)); await q.shot('threw-' + n).catch(() => ''); await q.killApp().catch(() => '') } process.exit(0) }
