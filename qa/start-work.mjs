// #87391: Start work on an issue of the Projects page while the project's distro (old bridge, no WSL host) is stopped; background agent checks must not start it
import { spawnSync } from 'node:child_process'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { openIt } from './drafts.mjs'
import { cases, verdict } from './mv.mjs'
import { PLUS } from './new-tab.mjs'
import { OFF } from './no-node.mjs'
import { linuxAgent } from './paired.mjs'
import { presence } from './released.mjs'
import { use } from './settle.mjs'
const { log, js, sleep, step } = q, D = 'qarun', J = (x, n = 2500) => (typeof x === 'string' ? x : JSON.stringify(x) ?? 'undefined').slice(0, n), up = () => q.running().split(',').includes(D)
const inside = (c, u = 'root') => { const r = spawnSync('wsl.exe', ['-d', D, '-u', u, '--cd', '/', '--exec', 'bash', '-s'], { input: c + '\n', encoding: 'utf8', timeout: 90000, windowsHide: true }); return `${r.stdout ?? ''}${r.stderr ?? ''}`.replaceAll('\0', '').trim() }
const list = (t) => log(`RUNNING ${t}: ${q.wsl('--list', '--running').replace(/\s*\r?\n\s*/g, ' | ') || '(empty)'}`)
/** the board and the project's GitHub name are answered here, with made-up data; every call is written down; a background agent check can be answered late */
const TABLE = (() => { const title = { kind: 'field', id: 'title', name: 'Title', dataType: 'TITLE' }
  return { project: { id: 'project-1', owner: 'acme', ownerType: 'organization', number: 1, title: 'QA board', url: 'https://github.com/orgs/acme/projects/1' }, selectedView: { id: 'view-1', number: 1, name: 'Table', layout: 'TABLE_LAYOUT', filter: '', fields: [title], groupByFields: [], sortByFields: [] }, totalCount: 3, parentFieldDropped: false,
    rows: [11, 12, 13].map((n, i) => ({ id: `item-${n}`, itemType: 'ISSUE', position: i, updatedAt: '2026-01-01T00:00:00Z', content: { number: n, title: `qa synthetic issue ${n}`, body: null, url: `https://github.com/acme/repo/issues/${n}`, state: 'OPEN', stateReason: null, isDraft: null, repository: 'acme/repo', assignees: [], labels: [], parentIssue: null, issueType: null }, fieldValuesByFieldId: {} })) } })()
const standIn = () => q.mainJs(`const m=require('electron').ipcMain._invokeHandlers;if(!m)return 'NO HANDLER MAP';if(globalThis.__calls)return 'already';globalThis.__calls=[];globalThis.__late=0;
const fixed={'gh:getProjectViewTable':{ok:true,data:${JSON.stringify(TABLE)}},'gh:listProjectViews':{ok:true,views:[{id:'view-1',number:1,name:'Table',layout:'TABLE_LAYOUT'}]},'gh:repoSlug':{owner:'acme',repo:'repo'}};const missing=Object.keys(fixed).filter(k=>!m.has(k));
for(const [k,f] of [...m])m.set(k,async(...a)=>{const c={t:Date.now(),k,a:''};try{c.a=JSON.stringify(a.slice(1)).slice(0,420)}catch{}globalThis.__calls.push(c);const late=/^preflight:(detect|refresh)Agents$/.test(k)&&!/wakeWslDistro":true/.test(c.a)?globalThis.__late:0;try{const r=fixed[k]??await f(...a);c.ms=Date.now()-c.t;c.r=/gents|preflight/i.test(k+c.a)?JSON.stringify(r)?.slice(0,200):'';if(late)await new Promise(r=>setTimeout(r,late));return structuredClone(r)}catch(e){c.ms=Date.now()-c.t;c.e=String(e.message).slice(0,200);if(late)await new Promise(r=>setTimeout(r,late));throw e}});return 'handlers '+m.size+', missing '+missing`)
const calls = async (t) => { const c = await q.mainJs(`return globalThis.__calls.filter(c=>c.t>=${t})`); return Array.isArray(c) ? c : [] }
const checks = (c) => c.filter((x) => /^preflight:(detect|refresh)Agents|preflight\.(detect|refresh)/.test(x.k + ' ' + x.a)), show = (c, t) => c.map((x) => `\n  +${x.t - t} ms ${x.k} ${x.a.slice(0, 260)} -> ${x.e ?? x.r ?? 'ok'} (${x.ms ?? 'open'} ms)`).join('')
const spaces = () => js(`return Object.values(g().worktreesByRepo).flat().map(w=>w.path)`), tabs = () => js(`const s=g();return {active:s.activeWorktreeId,tabs:(s.unifiedTabsByWorktree[s.activeWorktreeId]||[]).map(t=>[t.contentType,t.label,t.agent??t.launchAgent??null])}`)
const toasts = () => js(`return [...document.querySelectorAll('[data-sonner-toast],[role=alert],[role=dialog]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,500))`).catch(() => [])
const agents = () => inside(`for p in /proc/[0-9]*; do [ "$(readlink $p/exe)" = /opt/qa-agent/claude ] && echo "$(readlink $p/cwd)"; done; true`).split('\n').filter(Boolean)
const stop = async (t) => { list(`${t}, before stop`); for (let i = 0; i < 4 && (i === 0 || up()); i++) log(`stop: ${await q.stopDistro(D)}`); list(`${t}, stopped`); if (up()) throw new Error('SETUP: the distro does not stay stopped') }
const row = (n) => `[...document.querySelectorAll('button[aria-label="Start work"]')].find(b=>{let e=b;for(let i=0;i<8&&e;i++){e=e.parentElement;if(e&&/qa synthetic issue ${n}/.test(e.innerText))return !/qa synthetic issue (?!${n})/.test(e.innerText)}return false})`
async function board() {
  await js(`const s=g();s.setTaskResumeState({githubMode:'project'});s.openTaskPage({taskSource:'github'});await zz(5000);return g().activeView`); let rows
  for (let i = 0; i < 20; i++) { rows = await js(`return document.querySelectorAll('button[aria-label="Start work"]').length`); if (rows === 3) break; await sleep(1500) } await q.shot('board')
  log(`board: ${rows} Start work buttons; ` + J(await js(`return document.body.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,900)`))); if (rows !== 3) throw new Error('SETUP: the board does not show its three issues') }
/** follows one user action until the workspace has its agent, or for 150 s */
async function follow(t, t0, before) {
  const said = new Set(), H = []; let ran = null, made = [], agent = [], last = ''
  while (Date.now() - t0 < 150000) { const r = up(); if (r && ran === null) { ran = Date.now() - t0; list(`${t}, the distro came up after ${ran} ms`) } for (const x of await toasts()) said.add(x); made = (await spaces().catch(() => before)).filter((p) => !before.includes(p)); agent = r && made.length ? agents() : []
    const k = J([r, made, agent, [...said]]); if (k !== last) { last = k; H.push(`+${Math.round((Date.now() - t0) / 1000)} s ${k}`) } if (made.length && agent.length) { await sleep(8000); break } if (!made.length && Date.now() - t0 > 60000 && said.size) break; await sleep(1000) }
  list(`${t}, after`); await q.shot(t.replace(/\W+/g, '-')); log(`${t}: distro ${ran === null ? 'never came up' : `up after ${ran} ms`}\n  ${H.join('\n  ')}\n  tabs ${J(await tabs())}`)
  log(`CALLS ${t}, agent checks and creates:` + show((await calls(t0 - 4500)).filter((x) => checks([x]).length || /worktree.*creat|creat.*worktree/i.test(x.k + x.a)), t0)); if (up()) log(`worktrees on disk ${inside('git -c safe.directory=* -C /home/u/$(ls -t /home/u | grep ^sw | head -1)/cw worktree list')}`)
  return { ran, made, agent, said: [...said] } }
function judge(t, x, control) {
  const refused = x.said.some((s) => /agent is unavailable/i.test(s)), ok = x.ran !== null && x.made.length === 1 && x.agent.length > 0
  if (control) verdict(`${t} on the control: agent unavailable, no workspace`, x.made.length ? null : refused, x); else verdict(`${t}: the distro starts and the workspace is made with the agent`, ok && !refused, x) }
/** the distro has to stay stopped for `ms` */
async function quiet(t, ms) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (up()) { list(`${t}, STARTED after ${Date.now() - t0} ms`); return Date.now() - t0 } await sleep(700) } list(`${t}, still after ${ms / 1000} s`); return null }
async function all(control) {
  const w = 'sw' + Date.now().toString(36).slice(-4), P = `\\\\wsl.localhost\\${D}\\home\\u\\${w}\\cw`
  use(q.root); q.hold(D); linuxAgent(); rmSync(join(q.bin, 'claude.exe'), { force: true }); log(q.guest(D, 'guest-811.sh', w, 'unused' + w, '', '')); log('claude in the distro: ' + inside('bash -lc "command -v claude; claude --version"', 'u'))
  await step('start app', () => q.startApp(w, OFF)); await step('settings', q.basics); log('stand-ins ' + await standIn()); log('user there ' + J(await presence(true)))
  await js(`await g().updateSettings({defaultTuiAgent:'claude',githubProjects:{pinned:[],recent:[],lastViewByProject:{'organization:acme:1':{viewId:'view-1'}},activeProject:{owner:'acme',ownerType:'organization',number:1}}});await zz(1000);return 1`)
  log('project ' + J(await js(`const r=await g().addRepoPath(A.p,'git');await zz(5000);return r?.path`, { p: P }))); await openIt(P); await sleep(8000); log(`default agent ${await js('return g().settings.defaultTuiAgent')}, hosts ${J(await js('return (await window.api.runtimeEnvironments.wslHosts.getStatuses()).length'))}, workspaces ${J(await spaces())}`); await board()
  const startWork = async (t, n, prep) => { await stop(t); await board(); await sleep(3000); list(`${t}, before the click`); if (up()) throw new Error('SETUP: the distro came up before the click'); const before = await spaces(); if (prep) log('background check ' + J(await prep())); const t0 = Date.now(), c = await q.click(q.rect(row(n))); log(`Start work on issue ${n}: ${c}`); if (!/^clicked/.test(c)) throw new Error('SETUP: Start work was not clicked'); return judge(t, await follow(t, t0, before), control) }
  const part = async (t, f) => { log(`\n##### ${t}`); try { await f() } catch (e) { verdict(t, null, 'THREW ' + (e.stack || e)); await q.shot('threw-' + t.slice(0, 1)).catch(() => '') } }
  await part('A Start work, distro stopped', () => startWork('A Start work, distro stopped', 11))
  await part('B background agent check', async () => {
    const t = 'B background agent check'; q.hold(D); await openIt(P); await sleep(4000); await stop(t); const t0 = Date.now()
    await js(`window.dispatchEvent(new Event('blur'));await zz(300);window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));return 1`); log('new-tab menu ' + await q.click(q.rect(PLUS))); await sleep(2500); await q.shot('B-menu'); const own = checks(await calls(t0)); log(`agent checks by themselves: ${own.length}${show(own, t0)}`)
    const id = await js('return g().activeWorktreeId'); log('the same check once more, asked for directly ' + J(await js(`g().clearLocalDetectedAgents();const a=await g().ensureDetectedAgents(A.id);const b=await g().refreshDetectedAgents(A.id).catch(e=>'ERR '+e.message);return [a,b]`, { id })))
    const s = await quiet(t, 65000), c = checks(await calls(t0)); log(`CALLS ${t}:` + show(c, t0)); await q.esc(); verdict(`${t}: the distro stays stopped`, c.length ? s === null && !up() : null, { startedAfter: s, checks: c.length, bySelf: own.length }) })
  await part('C Start work during a background check', () => startWork('C Start work during a background check', 12, async () => { const id = await js(`return Object.values(g().worktreesByRepo).flat().find(w=>w.path===A.p)?.id`, { p: P }); await q.mainJs('globalThis.__late=4000;return 1'); const r = await js(`g().clearLocalDetectedAgents();void g().ensureDetectedAgents(A.id);void g().ensureDetectedAgents();return Object.values(g().isDetectingLocalAgentsByContext)`, { id }); setTimeout(() => q.mainJs('globalThis.__late=0;return 1').catch(() => ''), 6000); return r }))
  await part('D New Workspace window', async () => {
    const t = 'D New Workspace window', repo = await js(`return g().repos.find(r=>r.path===A.p)?.id`, { p: P }), DLG = `[...document.querySelectorAll('[role=dialog]')].find(e=>e.getClientRects().length&&/Create worktree/.test(e.innerText))`
    q.hold(D); await openIt(P); await sleep(3000); await stop(t); const t0 = Date.now(); await js(`g().openModal('new-workspace-composer',{initialRepoId:A.repo,telemetrySource:'sidebar'});await zz(5000);return 1`, { repo }); await q.shot('D-window'); const s = await quiet(`${t}, open`, 25000); log(`LOOK ${t}: with the window open the distro ${s === null ? 'stays stopped' : `started after ${s} ms`}; window ${J(await js(`return (${DLG})?.innerText.replace(/\\s*\\n+\\s*/g,' | ').slice(0,900)??'NOT OPEN'`))}`); log(`CALLS ${t}, open:` + show(checks(await calls(t0)), t0)); if (s !== null) return
    log('name ' + await q.click(q.rect(`[...(${DLG}?.querySelectorAll('input')||[])].find(e=>e.getClientRects().length&&/name/i.test(e.placeholder))`))); await q.type(`d${w}`); await sleep(1500); await q.shot('D-filled'); list(`${t}, before Create`); const before = await spaces(), t1 = Date.now(), c = await q.click(q.rect(`[...(${DLG})?.querySelectorAll('button')||[]].find(b=>/^Create( |\\n|$)/.test(b.innerText.trim())&&!/more/i.test(b.innerText))`)); log('Create ' + c); if (!/^clicked/.test(c)) return log(`LOOK ${t}: Create was not clicked`)
    const x = await follow(t, t1, before); log(`LOOK ${t}: after Create, workspace ${x.made.length ? 'made' : 'NOT made'}, default agent ${x.agent.length ? 'runs' : 'does NOT run'}, distro ${x.ran === null ? 'not started' : 'started'}; ${J(x)}`) })
}
export const run = (control) => { app(); return cases(['start work', () => all(control)]) }
