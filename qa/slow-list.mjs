// #85662: wsl.exe slow to start. The distro lists on Orca's own code in an Electron main process, then the built app
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import * as q from './lib.mjs'
const { log, sleep, js } = q, snap = (n) => Promise.race([q.shot(n).catch((e) => 'NO SHOT ' + e.message), sleep(9000)]), J = (x, n = 1500) => JSON.stringify(x)?.slice(0, n)
const say = join(q.tmp, 'slow'), said = () => { try { return readFileSync(join(say, 'said.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] } }, starts = () => { try { return readFileSync(join(say, 'starts.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] } }
const rules = (r) => { mkdirSync(say, { recursive: true }); for (const f of ['said.log', 'starts.log']) rmSync(join(say, f), { force: true }); writeFileSync(join(say, 'slow.json'), JSON.stringify(r)) }
const has = (d) => q.running().split(',').includes(d), exe = () => join(q.root, 'node_modules/electron/dist/electron.exe')
const isFix = () => existsSync(join(q.root, 'src/main/git/command-runner/process-capture/windows-worker-probe.ts'))
async function stopped(d) { for (let k = 0; k < 4; k++) { q.wsl('--terminate', d); await sleep(6000); if (!has(d)) return true } return false }
/** one question in a fresh Electron; `during` runs once it is asked */
async function ask(what, { slow = [], hold = 0, during = null, after = false } = {}) {
  rules(slow); const env = {}; for (const [k, v] of Object.entries(process.env)) if (!/^(ORCA_|NODE_OPTIONS$|WSL_UTF8$|WSLENV$)/i.test(k)) env[k] = v
  const c = spawn(exe(), [join(q.root, 'out', 'qa-list')], { env: { ...env, ORCA_BACKGROUND_LAUNCH: '1', QA_SLOW_DIR: say, QA_WHAT: what, QA_HOLD: String(hold), QA_AFTER: after ? '1' : '' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }); let text = ''; for (const s of [c.stdout, c.stderr]) s.on('data', (d) => { text += d })
  const over = new Promise((r) => c.on('exit', (code) => r(code))); const end = Date.now() + 100000; let did = false
  while (Date.now() < end && c.exitCode === null && !said().some((x) => x.done || x.broke)) { if (!did && during && said().some((x) => x.asked)) { did = true; await during() } await sleep(50) }
  await Promise.race([over, sleep(5000)]); if (c.exitCode === null) c.kill()
  const s = said(), d = s.find((x) => x.done), st = starts(); log(`ASK ${what} ${J({ slow, hold })}: ${J(d ?? s)}\n${st.map((x) => J({ ...x, at: x.at - (s.find((y) => y.asked)?.at ?? x.at) })).join('\n')}`); if (!d) log('OUTPUT ' + text.slice(-900)); return { d, st, thread: st.find((x) => x.line.includes('--list'))?.thread }
}
const verdict = (t, ok, x) => log(`VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${t} | ${J(x, 700)}`)
const real = () => q.wsl('--list', '--quiet').split(/\r?\n/).map((s) => s.trim()).filter(Boolean).sort()
/** after = false: the question waits behind another start; true: wsl.exe has answered and its answer waits behind another start */
async function stopWhile(fix, after = false) {
  for (const [hold, n] of [[17000, 2], [4000, 3]]) for (const what of ['state', 'homes']) for (let k = 1; k <= n; k++) {
    if (!has('qastop')) q.hold('qastop'); if (!has('qastop')) { verdict('2 setup', null, 'qastop does not run'); continue }
    let off; const { d, st } = await ask(what, { slow: [{ match: 'QA-HOLD', ms: hold }, ...(after ? [{ match: '--list --running', ms: 200 }] : [])], hold, after, during: async () => { await sleep(1000); spawn('wsl.exe', ['--terminate', 'qastop'], { windowsHide: true, stdio: 'ignore' }); off = Date.now(); await sleep(1500); log('stopped from outside, runs now: ' + has('qastop')) } })
    const at0 = has('qastop'); await sleep(8000); const later = has('qastop'), named = st.filter((x) => /-d\S* ?.*qastop|--distribution qastop/i.test(x.line)).length, ans = what === 'state' ? d?.answer : d?.answer && { confirmed: d.answer.confirmed, qastop: d.answer.homes.some((h) => /qastop/i.test(h)) }
    const held = st.find((x) => x.held === hold), list = st.find((x) => x.line.includes('--list --running')), inTime = held && (!after || (list && list.at <= held.at))
    const t = `${after ? '2b, the ANSWER waits:' : '2'} distro stopped 1 s after the question, worker held ${hold / 1000} s, ${what === 'state' ? 'running state' : 'background home folders'}, try ${k}`, x = { answer: ans ?? d?.error, ms: d?.ms, startedAgain: at0 || later, wslStartsNamingIt: named }
    verdict(t, !d || !off || !inTime ? null : hold === 17000 ? (what === 'state' ? (fix ? ans === 'unverifiable' : true) : true) && !(at0 || later) : !(at0 || later), x)
  }
}
export async function lists2() {
  log('build ' + q.sh(process.execPath, [join(q.here, 'slowlist/build.mjs'), q.root, join(q.root, 'out', 'qa-list')], 200000)); q.hold('qarun'); q.hold('qastop'); await stopWhile(isFix(), true)
}
export async function lists() {
  log('build ' + q.sh(process.execPath, [join(q.here, 'slowlist/build.mjs'), q.root, join(q.root, 'out', 'qa-list')], 200000)); const fix = isFix(); log(`the PR's list worker is there: ${fix}; real distros ${J(real())}`)
  q.hold('qarun'); q.hold('qastop')
  for (const [what, match] of [['running', '--list --running'], ['installed', '--list --quiet']]) for (const ms of [0, 1500, 4000]) for (const k of [1, 2]) {
    const { d, st, thread } = await ask(what, { slow: [{ match, ms }] }), was = st.some((x) => x.held === ms && x.line.includes(match)); const block = d?.longestMainBlockMs
    verdict(`1 ${what} list, wsl.exe ${ms} ms slow, try ${k}: ${ms ? (fix ? 'the main thread stays free' : 'main blocks as expected') : 'baseline'}`, !d || !was ? null : ms === 0 ? true : fix ? block < 200 : block >= ms * 0.95, { longestMainBlockMs: block, ms: d?.ms, thread, answer: d?.answer ?? d?.error })
  }
  await stopWhile(fix)
  for (let k = 1; k <= 2; k++) { const { d, st } = await ask('installed', { slow: [{ match: 'QA-HOLD', ms: 17000 }], hold: 17000 }), want = real(); verdict(`3 installed list behind 17 s, try ${k}: the real distros`, !d || !st.some((x) => x.held === 17000) ? null : J([...(d.answer ?? [])].sort()) === J(want), { answer: d?.answer, want, ms: d?.ms }) }
  for (let k = 1; k <= 2; k++) { const off = await stopped('qastop'), { d } = await ask('home'); verdict(`4 home folder of the stopped distro on a user action, try ${k}`, !d || !off ? null : /qastop.*home.u$/i.test(String(d.answer)), { answer: d?.answer, ms: d?.ms, runsNow: has('qastop') }) }
}
const BAD = /No WSL distros found|not installed in WSL|distro is (not installed|unavailable|missing)|no longer an installed|isn.t installed any more|WSL is not (available|installed)|distro is missing|qarun[^|]{0,40}(is |was )?(stopped|not running|missing|unavailable)/i
export async function app(cases = [['baseline', []], ['installed list 17 s late', [{ match: '--list --quiet', ms: 17000 }]]], views = ['project', 'picker', 'workspace']) {
  q.hold('qarun'); log(q.wsl('-d', 'qarun', '-u', 'u', '--', 'bash', '-c', 'mkdir -p /mnt/c/qaslow/p && cd /mnt/c/qaslow/p && git init -q -b main && echo x > a.txt && git add -A && git -c user.name=q -c user.email=q@example.invalid commit -qm x; ls'))
  const main = join(q.root, 'out', 'main'), slow = join(q.here, 'slowlist/slow.cjs').replaceAll('\\', '/')
  for (const f of ['index.js', 'worker-thread-child-process-entry.js']) { const p = join(main, f), s = readFileSync(p, 'utf8'); log(`${f}: ${s.length} bytes, begins ${J(s.slice(0, 90))}`); if (/^import[ {*"']/m.test(s.slice(0, 3000))) return verdict('5 setup', null, f + ' is an ES module'); writeFileSync(p, `"use strict";require(${JSON.stringify(slow)});\n${s}`) }
  const env = { QA_SLOW_DIR: say, ...(views[0] === 'icon' ? { ORCA_BACKGROUND_LAUNCH: undefined } : {}) }; rules([]); await q.step('start app', () => q.startApp('sl', env)); await q.step('settings', q.basics)
  const id = await js(`await g().updateSettings({experimentalWslHosts:true});const r=await g().addRepoPath('C:\\\\qaslow\\\\p','git');await zz(2000);await g().updateProject('repo:'+r.id,{localWindowsRuntimePreference:{kind:'wsl',distro:'qarun'}});await zz(2500);return r.id`); log('project ' + J(id))
  const LOOK = { workspace: `g().closeSettingsPage?.();g().setActiveView('terminal');const w=(g().worktreesByRepo[${JSON.stringify(id)}]||[])[0];if(!w)return 'no workspace';g().setActiveWorktree(w.id);return w.path`, project: `g().closeSettingsPage?.();g().openSettingsTarget({pane:'repo',repoId:${JSON.stringify(id)},hostId:'local',sectionId:'hosts'});g().openSettingsPage();for(let i=0;i<20;i++){await zz(250);const b=[...document.querySelectorAll('button')].find(b=>/^Hosts & runtime/.test(b.innerText.trim())&&b.getClientRects().length);if(b){b.click();break}if(document.querySelector('[aria-label="Project runtime"]'))break}return 1`, picker: `g().openSettingsPage();g().openSettingsTarget({pane:'servers',repoId:null,sectionId:'wsl-hosts'});for(let i=0;i<30;i++){await zz(250);const b=[...document.querySelectorAll('button')].find(b=>/^Add WSL distro$/.test(b.innerText.trim())&&b.getClientRects().length&&!b.disabled);if(b){b.click();return 'pressed'}}return 'no button'` }
  const within = (p, ms) => Promise.race([p.catch((e) => 'ERR ' + e.message), sleep(ms).then(() => 'NO ANSWER')]), seen = () => within(js(`const d=[...document.querySelectorAll('[role=dialog]')].at(-1);const m=document.querySelector('[aria-label="Project runtime"]');let e=m;for(let i=0;i<9&&e?.parentElement&&e.innerText.length<500;i++)e=e.parentElement;const ic=[...document.querySelectorAll('button[aria-label*="WSL distro"]')].filter(b=>b.getClientRects().length).map(b=>b.getAttribute('aria-label')).filter(x=>!/^Add WSL distro/.test(x));return ((ic.length?'ICON '+ic.join(' ; ')+' | ':'')+(d??e??document.body).innerText).replace(/\\s*\\n+\\s*/g,' | ').slice(0,3000)`), 4000)
  if (views[0] === 'icon') return icon({ id, env, seen, within, open: LOOK.workspace })
  for (const [t, rule] of cases) for (const what of views) {
    log('quit ' + await q.quitApp()); if (!has('qarun')) q.hold('qarun'); rules(rule); await q.step(`start app, ${t}, ${what}`, () => q.startApp('sl', env)); const open = within(js(LOOK[what]), 12000), l = []; let bad = [], n = 0, last = ''
    const win = () => starts().filter((x) => rule.length ? rule.some((r) => new RegExp(r.match).test(x.line)) : x.line.includes('--list')), T0 = Date.now()
    while (Date.now() - T0 < (views.length === 1 ? 75000 : 32000)) { const at = Date.now(), x = await seen(), inside = existsSync(join(say, 'starts.log')); l.push([at, x]); if (x !== last) { log(`${t} ${what} ${((at - T0) / 1000).toFixed(1)} s: ${x}`); await snap(`slow-${t}-${what}-${++n}`.replace(/\W+/g, '-')); last = x } if (BAD.test(x)) bad.push(((at - T0) / 1000).toFixed(1)); await sleep(700) }
    log(`${what} opened: ${J(await open)}`); const w = win(); log('installed lists started ' + J(w.map((x) => ({ from: ((x.at - T0) / 1000).toFixed(1), held: x.held, fail: x.fail, thread: x.thread })))); const during = l.filter(([at]) => w.some((x) => x.fail ? at > x.at : x.held && at > x.at && at < x.at + x.took)).length
    verdict(`5 ${{ picker: 'distro picker', project: 'runtime page of a WSL project', workspace: 'open WSL project' }[what]}, ${t}: never "no distros", "missing" or "stopped"`, rule.length && !during ? null : !bad.length, { badAtSeconds: bad, looksDuringTheDelay: during, end: last.slice(0, 400) })
  }
}
/** the icon after late or failed running lists, then the lists work again and nobody touches the app; the window is shown on the runner */
async function icon({ id, env, seen, within, open }) {
  for (const [t, rule] of [['running list fails', [{ match: '--list --running', fail: true }]], ['running list 17 s late', [{ match: '--list --running', ms: 17000 }]], ['running list fails, again', [{ match: '--list --running', fail: true }]]]) {
    log('quit ' + await q.quitApp()); if (!has('qarun')) q.hold('qarun'); rules(rule); await q.step(`start app, ${t}`, () => q.startApp('sl', env)); const shown = await q.mainJs(`const {BrowserWindow:B}=require('electron');const w=B.getAllWindows()[0];w.show();await new Promise(r=>setTimeout(r,1500));return {visible:w.isVisible(),minimized:w.isMinimized()}`).catch((e) => 'ERR ' + e.message); log('window ' + J(shown)); log('opened ' + J(await within(js(open), 12000)))
    const T0 = Date.now(), sec = (x) => ((x - T0) / 1000).toFixed(1), label = (x) => x.match(/^ICON (.*?) \| /)?.[1]; let up = 0, last = ''; while (Date.now() - T0 < 150000 && !up) { const x = await seen(); if (label(x)) { up = Date.now(); last = label(x) } else await sleep(700) } if (!up) { verdict(`6 ${t}: the icon goes away by itself`, null, 'the icon did not show within 150 s'); continue }
    log(`${t}: icon at ${sec(up)} s: ${last}`); await snap(`icon-${t}-up`.replace(/\W+/g, '-')); await sleep(8000); const still = label(await seen()); writeFileSync(join(say, 'slow.json'), '[]'); const ok = Date.now(); log(`lists work again at ${sec(ok)} s; icon then: ${still}`)
    let gone = 0; while (Date.now() - ok < 190000 && !gone) { const x = await seen(); if (x !== 'NO ANSWER' && !x.startsWith('ERR') && !label(x)) { await sleep(3000); if (!label(await seen())) gone = Date.now() - 3000 } await sleep(1000) } await sleep(1500); await snap(`icon-${t}-end`.replace(/\W+/g, '-'))
    const end = await q.mainJs(`const w=require('electron').BrowserWindow.getAllWindows()[0];return w.isVisible()&&!w.isMinimized()`).catch(() => null); log('running lists ' + J(starts().filter((x) => /--list --running/.test(x.line)).map((x) => [sec(x.at), x.fail ? 'fails' : x.held ? 'late' : 'works', x.thread]), 3000)); verdict(`6 ${t}: the icon goes away by itself`, shown?.visible !== true || end !== true || !still ? null : !!gone && gone - ok <= 150000, { icon: last, goneAfterListsWorkS: gone ? ((gone - ok) / 1000).toFixed(1) : 'never in 190', goneAfterIconS: gone ? ((gone - up) / 1000).toFixed(1) : null, window: shown })
  }
}
export async function run(which) { log(`app sha ${q.sh('git', ['-C', q.root, 'rev-parse', 'HEAD'])}`); try { await { lists, lists2, app, icon: () => app([], ['icon']), app3: () => app([['baseline', []], ['running list fails', [{ match: '--list --running', fail: true }]], ['first running list 17 s late, later ones normal', [{ match: '--list --running', ms: 17000, n: 1 }]], ['first running list 7 s late, later ones normal', [{ match: '--list --running', ms: 7000, n: 1 }]]], ['workspace']), app2: () => app([['baseline', []], ['installed list fails', [{ match: '--list --quiet', fail: true }]], ['running list 17 s late', [{ match: '--list --running', ms: 17000 }]], ['running list fails', [{ match: '--list --running', fail: true }]]]) }[which]() } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { if (!/^lists/.test(which)) try { await q.killApp() } catch {} process.exit(0) } }
