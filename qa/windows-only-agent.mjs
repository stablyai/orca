// Agent installed only on Windows: new workspaces on a WSL host. Copy into qa/ and call run().
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as q from './lib.mjs'
import { app } from './repoint.mjs'
import { hostProject, terminal } from './bridge-drop.mjs'
import { openIt } from './drafts.mjs'
import { linuxAgent } from './paired.mjs'
const { log, js, sleep, step } = q, short = (x, n = 900) => JSON.stringify(x)?.slice(0, n)
const OFF = { ORCA_WSL_MOVE_AUTO: '0' }
const root = (c) => q.wsl('-d', 'qarun', '-u', 'root', '--exec', 'bash', '-c', c).trim()
const user = (c) => q.wsl('-d', 'qarun', '-u', 'u', '--exec', 'bash', '-lc', c).trim()
const winLog = join(q.bin, 'windows-claude.log')
const rpc = (method, params) => js(`return await window.api.runtimeEnvironments.call({selector:'wsl:qarun',method:A.method,params:A.params,wake:true,timeoutMs:120000})`, { method, params })
const enter = async () => { const W = await q.win(), e = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }; await W.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', unmodifiedText: '\r', ...e }); await W.send('Input.dispatchKeyEvent', { type: 'keyUp', ...e }); W.close() }
export async function run(mode) {
  app(); try { await parts(mode) } catch (e) { log('CASE THREW ' + e.stack); await q.shot('threw').catch(() => '') } finally { try { await q.killApp() } catch {} process.exit(0) }
}
/** #84264: a refused CLI launch leaves no tab behind, a launch that works adds one. Tabs are read in the window and on the host */
async function leftover({ made, repo, w, H, state, type, selector }) {
  const tabs = (id) => js(`return (g().unifiedTabsByWorktree[A.id]||[]).map(t=>[t.id,t.contentType,t.label])`, { id }), hostTabs = async (id) => { const r = (await rpc('session.tabs.list', { worktree: `id:${id}` })); return r?.ok ? (r.result?.tabs ?? r.result?.snapshot?.tabs ?? r.result) : r?.error }
  const ids = (l) => Array.isArray(l) ? l.map((t) => Array.isArray(t) ? t[0] : t.id ?? t.tabId ?? JSON.stringify(t)).sort().join() : JSON.stringify(l), seen = () => root('cat /opt/qa-agent/claude-stand-in.jsonl.turns.log 2>/dev/null; true').split('\n').filter(Boolean).map((x) => x.slice(0, 240))
  const first = await tabs(made.id), own = first.find((t) => t[1] === 'terminal')?.[0]; log('SETUP tabs ' + short(first)); if (!own) throw new Error('SETUP: no terminal tab')
  // back to the terminal that was open before, whatever tab a launch put in front
  const front = async () => { await js(`g().setActiveWorktree(A.id);await zz(1500);return 1`, { id: made.id }); if ((await tabs(made.id)).length > 1) await q.shot(`more-tabs-${Date.now()}`); await js(`const t=(g().unifiedTabsByWorktree[A.id]||[]).find(t=>t.id===A.own);if(t)g().activateTab?.(t.id);await zz(500);g().setActiveTab?.(t?.entityId??A.own);await zz(2500);return 1`, { id: made.id, own }); log('terminal focus ' + await q.click(q.rect(`[...document.querySelectorAll('.xterm-screen,.xterm')].find(e=>e.getClientRects().length)`))) }
  await type('mark', 'QAV=same; echo set', 15000)
  const launch = async (name, sel, json, watch) => {
    await front(); const flash = new Set(), before = [await tabs(watch), await hostTabs(watch), await state()], start = seen().length; let on = true; const poll = (async () => { while (on) { for (const t of await tabs(watch).catch(() => [])) flash.add(JSON.stringify(t)); await sleep(700) } })()
    const got = await type(name, `$O agent launch --agent claude --surface terminal --worktree '${sel}' --prompt "hi"${json}`, 150000); await sleep(15000); on = false; await poll; const after = [await tabs(watch), await hostTabs(watch), await state()]; await q.shot('left-' + name)
    log(`RESULT ${name}: exit ${got.exit}\n--- output\n${got.out.slice(0, 2500)}\n--- error output\n${got.err.slice(0, 2500)}\n---\n  tabs before ${short(before[0])}\n  tabs after  ${short(after[0])}\n  ever shown  ${short([...flash], 1500)}\n  host before ${short(before[1], 1500)}\n  host after  ${short(after[1], 1500)}\n  processes ${short(before[2])} -> ${short(after[2])}`)
    return { got, before, after, agent: seen().slice(start) }
  }
  const verdict = (t, ok, x) => log(`VERDICT ${ok === null ? 'NO RESULT' : ok ? 'PASS' : 'FAIL'} ${t} | ${short(x, 700)}`), same = (x) => ids(x.before[0]) === ids(x.after[0]) && ids(x.before[1]) === ids(x.after[1]), why = (x) => /only on Windows|agent_unconfigured/i.test(x.got.out + x.got.err)
  const works = async (name) => { await front(); const a = await type(name, 'echo $QAV-$((6*7))', 20000); verdict(`${name}: the terminal from before still works, same shell`, a.out === 'same-42', a) }
  for (const [n, json] of [['1a', ' --json'], ['1b', '']]) { const x = await launch(n, selector, json, made.id); verdict(`${n} refused with the Windows-only reason`, x.got.exit !== 'NOT ENDED' ? x.got.exit !== '0' && why(x) : null, [x.got.exit, x.got.err || x.got.out]); verdict(`${n} the tab list is the same as before`, same(x), [x.before[0], x.after[0]]); await works(`${n}-shell`) }
  const more = await rpc('worktree.create', { repo, name: `empty-${w}` }), e = more?.result?.worktree; log('second workspace ' + short(more)); if (e?.id) {
    const x = await launch('3a', `id:${e.id}`, '', e.id); verdict('3a a workspace that was never opened: refused, still no tab', why(x) && !x.before[0].length ? same(x) : null, [x.got.exit, x.got.err || x.got.out, x.before[1], x.after[1]])
    await js(`await g().fetchWorktrees(A.repo);g().setActiveWorktree(A.id);await zz(6000);for(let i=0;i<4;i++){for(const t of g().unifiedTabsByWorktree[A.id]||[])t.contentType==='terminal'?g().closeTab(t.entityId):g().closeUnifiedTab(t.id);await zz(2000)}return 1`, { repo, id: e.id }); await sleep(3000); const b = [await tabs(e.id), await hostTabs(e.id)]; await q.shot('empty-before')
    const a = await rpc('agent.launch', { agent: 'claude', surface: 'terminal', prompt: { text: 'hi', delivery: 'submit' }, target: { kind: 'existing', worktree: `id:${e.id}` } }); await sleep(15000); const c = [await tabs(e.id), await hostTabs(e.id)]; await q.shot('empty-after'); verdict('3b an open workspace with every tab closed, launch over RPC: refused, still no tab', b[0].length ? null : !a?.ok && !c[0].length && ids(b[1]) === ids(c[1]), { answer: a?.error ?? a, before: b, after: c, toasts: await js(`return [...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText)`) })
  }
  linuxAgent(); log('claude in the distro now: ' + user('command -v claude')); await sleep(3000); const y = await launch('2', selector, '', made.id); verdict('2 with Claude in the distro: one new tab, Claude runs', y.got.exit === '0' && y.after[0].length === y.before[0].length + 1 && y.agent.length > 0, [y.got.exit, y.after[0], y.agent]); await works('2-shell')
  // a launch that fails for another reason keeps its tab, which explains it: the workspace's folder is gone from the disk
  if (!e?.id) return verdict('4 a launch that fails for another reason keeps its tab', null, 'no second workspace')
  user(`mv '${e.path}' '${e.path}-away'`); await sleep(3000); const z = await launch('4', `id:${e.id}`, '', e.id), text = z.got.err + z.got.out, failed = z.got.exit !== '0' && z.got.exit !== 'NOT ENDED' && !/agent_unconfigured|only on Windows/i.test(text)
  await js(`g().setActiveWorktree(A.id);await zz(5000);return 1`, { id: e.id }); await q.shot('left-4-tab'); verdict('4 a launch that fails for another reason keeps its tab', failed ? z.after[0].length > z.before[0].length || ids(z.after[1]) !== ids(z.before[1]) : null, [z.got.exit, text.slice(0, 400), z.before, z.after]); log('page ' + short(await js(`return document.body.innerText.slice(-900)`), 1200)); user(`mv '${e.path}-away' '${e.path}'`)
}
/** #83969: the New Workspace window for a Git project, Claude as CLI and as Chat, first only on Windows, then in the distro */
async function gitWindow(repo, w, H, state, brief) {
  const DLG = `[...document.querySelectorAll('[role=dialog]')].find(e=>e.getClientRects().length&&/Create worktree/.test(e.innerText))`, POP = `[...document.querySelectorAll('[role=menu],[data-radix-popper-content-wrapper]')].filter(e=>e.getClientRects().length)`
  const NAME = `[...(${DLG}?.querySelectorAll('input')||[])].find(e=>e.getClientRects().length&&/name/i.test(e.placeholder))`, FIELD = `[...(${DLG}?.querySelectorAll('[data-contextual-tour-target=workspace-creation-agent] button')||[])].find(b=>b.innerText.trim())`
  const seen = () => root('cat /opt/qa-agent/claude-stand-in.jsonl.turns.log 2>/dev/null; true').split('\n').filter(Boolean).map((x) => x.slice(0, 240))
  const now = (name) => js(`const vis=e=>e.getClientRects().length,b=document.body.innerText;return {window:(${DLG})?.innerText.replace(/\\n+/g,' | ').slice(0,700)??'closed',notices:[...document.querySelectorAll('[data-sonner-toast]')].map(e=>e.innerText.slice(0,700)),reason:[...new Set(b.split('\\n').filter(x=>/only on Windows|Couldn.t create|Couldn.t open|Install it inside/i.test(x)))],buttons:[...document.querySelectorAll('button')].filter(vis).map(b=>b.innerText.trim()).filter(t=>/^(Retry|Try again|Back|Dismiss|Edit)/.test(t)),active:(g().activeWorktreeId||'').replace(/^.*?::/,''),known:Object.values(g().worktreesByRepo).flat().map(x=>x.path).filter(p=>p.includes(A.name)),tabs:(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label])}`, { name })
  const disk = (name) => user(`git -C ${H}/cw worktree list | grep -c ${name}; true`)
  async function make(title, name, how, before) {
    log(`\n##### ${title}`); await js(`g().closeModal();await zz(800);g().openModal('new-workspace-composer',{initialRepoId:A.repo,telemetrySource:'sidebar'});await zz(7000);return 1`, { repo }); log('name ' + await q.click(q.rect(NAME))); await q.type(name); await sleep(1200)
    log('agent field ' + await js(`return (${FIELD})?.innerText??'NO FIELD'`) + ' ' + await q.click(q.rect(FIELD))); await sleep(5000)
    log('Claude ' + await q.click(q.rect(`${POP}.flatMap(e=>[...e.querySelectorAll('[role=tab],[role=menuitem],[role=menuitemradio],[role=option]')]).find(e=>/^Claude/.test((e.getAttribute('aria-label')||e.title||e.innerText).trim()))`))); await sleep(2000)
    // choosing where it opens closes the list; the icon in the field then says which one it is
    const WAY = `${POP}.flatMap(e=>[...e.querySelectorAll('[role=radio],button')]).filter(e=>e.innerText.trim()===${JSON.stringify(how)}).at(-1)`, chosen = () => js(`const c=[...(${FIELD})?.querySelectorAll('svg')||[]].map(e=>e.getAttribute('class')).join(' ');return /message-square/.test(c)?'Chat':/square-terminal/.test(c)?'Terminal':c`), openList = () => js(`return ${POP}.length>0`)
    for (let i = 0; i < 4 && (await chosen() !== how || await openList()); i++) { if (!await openList()) { await q.click(q.rect(FIELD)); await sleep(3000) } await q.shot(`git-${name}-picker-${i}`); log(`open in ${how}: ` + await q.click(q.rect(WAY))); await sleep(2000); if (await openList()) { await q.esc(); await sleep(1000) } }
    const surface = await chosen(), field = await js(`return [(${FIELD})?.innerText,(${NAME})?.value]`); await q.shot(`git-${name}-filled`); log(`opens as ${short(surface)}, field and name ${short(field)}`)
    if (!/Claude/.test(field?.[0] ?? '') || field[1] !== name || surface !== how) { log(`RESULT ${title}: NO RESULT, the window was not filled in as wanted`); await js(`g().closeModal();await zz(1000);return 1`); return false }
    if (before && !await before(name)) { log(`RESULT ${title}: NO RESULT, see the line above`); await js(`g().closeModal();await zz(1000);return 1`); return false }
    const was = seen().length; log('Create ' + await q.click(q.rect(`[...${DLG}.querySelectorAll('button')].find(b=>/^Create( |\\n|$)/.test(b.innerText.trim())&&!/more/i.test(b.innerText))`)))
    const said = new Set(); for (let i = 0; i < 50; i++) { for (const m of await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=alert]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.slice(0,700))`).catch(() => [])) said.add(m); await sleep(500) }
    await q.shot(`git-${name}-after`); log(`RESULT ${title}: on disk ${disk(name)}, notices ${short([...said], 2500)}\n  page ${short(await now(name), 3000)}\n  distro's Claude ${short(seen().slice(was), 900)}\n  processes ${short(await state(), 900)}`); return true
  }
  const install = () => { linuxAgent(); log('claude in the distro now: ' + user('command -v claude')) }, retry = async (name) => { const was = seen().length; log('Retry ' + await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^(Retry|Try again)$/.test(b.innerText.trim()))`))); await sleep(30000); await q.shot(`git-${name}-retried`); log(`RESULT ${name}, Retry with Claude in the distro: on disk ${disk(name)}\n  page ${short(await now(name), 3000)}\n  distro's Claude ${short(seen().slice(was), 900)}`) }
  if (/^real/.test(brief)) {
    // a click on a row that says "Not installed" installs Orca's own copy, and then the create is allowed on purpose
    const copies = () => user(`find ~ -xdev -type f -iname '*claude*' -size +20M 2>/dev/null; true`).split('\n').filter(Boolean), loading = () => js(`return [...new Set(document.body.innerText.split('\\n').filter(x=>/Downloading|Installing/i.test(x)))]`)
    const goes = async (name) => { root('rm -f /usr/local/bin/claude'); await sleep(35000); const f = await js(`return [(${FIELD})?.innerText,(${NAME})?.value,(${DLG})?.innerText.replace(/\\n+/g,' | ').slice(0,600)]`), c = copies(), d = await loading(), left = user('command -v claude; true'); await q.shot(`git-${name}-removed`); log(`before Create: field ${short(f)}, copies of Claude in the distro ${short(c)}, downloads ${short(d)}, claude in the distro "${left}"`); return /Claude/.test(f?.[0] ?? '') && !c.length && !d.length && !left.includes('/usr/local') }
    const counts = () => user(`git -C ${H}/cw worktree list; true`).split('\n').map((x) => x.split(' ')[0])
    for (const how of brief === 'realchat' ? ['Chat'] : ['Terminal', 'Chat']) {
      const name = `real${how[0].toLowerCase()}${w}`; install(); await sleep(6000); await js(`location.reload();return 1`).catch(() => 0); await sleep(12000); log('worktrees before ' + short(counts())); if (!await make(`only on Windows, ${how}`, name, how, goes)) continue
      log(`worktrees after ${short(counts())}; VERDICT ${user(`git -C ${H}/cw worktree list | grep -c ${name}; true`) === '0' ? 'PASS' : 'FAIL'} ${how}: no workspace on disk`); log('panel buttons ' + short(await js(`return [...document.querySelectorAll('button')].filter(e=>e.getClientRects().length).map(b=>b.innerText.trim()).filter(t=>/^(Retry|Dismiss)/.test(t))`)))
      install(); await sleep(6000); await retry(name)
    }
    return
  }
  if (brief) { await make('only on Windows, CLI', `gone${w}`, 'Terminal'); install(); await sleep(3000); return void await make('in the distro, CLI', `hcli${w}`, 'Terminal') }
  if (await make('1 only on Windows, CLI', `gone${w}`, 'Terminal')) { install(); await retry(`gone${w}`) } else install()
  root('rm -f /usr/local/bin/claude'); log(`claude taken away again: "${user('command -v claude')}"`); await sleep(3000); await make('3 only on Windows, Chat', `gchat${w}`, 'Chat')
  install(); await sleep(3000); await make('4 in the distro, CLI', `hcli${w}`, 'Terminal'); await make('4 in the distro, Chat', `hchat${w}`, 'Chat')
}
async function parts(mode) {
  mkdirSync(q.bin, { recursive: true })
  // npm puts a shim without an extension on the Windows PATH; that is what the distro's shell finds.
  writeFileSync(join(q.bin, 'claude'), `#!/bin/sh\necho "started $*" >> "$(dirname "$0")/windows-claude.log"\nsleep 600\n`)
  const w = `o${Date.now().toString(36).slice(-4)}`, H = `/home/u/${w}`
  q.hold('qarun'); root('rm -f /usr/local/bin/claude')
  const made = await hostProject('winonly', w), repo = made.id.split('::')[0]
  log(`SETUP claude in the distro (expected: none, or a path under /mnt): "${user('command -v claude')}"`)
  const state = async () => ({
    worktrees: user(`git -C ${H}/cw worktree list | wc -l`),
    folders: ((await rpc('folderWorkspace.list'))?.result?.folderWorkspaces ?? []).map((f) => f.name),
    windowsCopy: existsSync(winLog) ? readFileSync(winLog, 'utf8').trim().split('\n') : [],
    distroCopy: user("ps -eo pid,args | grep '[c]laude' | cut -c1-160").split('\n')
  })
  if (mode === 'later') {
    // #84488: the call of a direct task start; the board itself needs a GitHub sign-in and is not used
    const terms = async (id) => { const r = await rpc('session.tabs.list', { worktree: `id:${id}` }); return r?.ok ? short(r.result, 700) : short(r?.error) }
    const make = async (t, params, expectCreated) => { const was = await state(), a = await rpc('worktree.create', { repo, ...params }); await sleep(10000); const now = await state(), id = a?.result?.worktree?.id; log(`RESULT ${t}: ${a?.ok ? 'CREATED' : 'REFUSED ' + short(a?.error ?? a, 2000)}\n  before ${short(was)}\n  after  ${short(now)}\n  tabs on the host ${id ? await terms(id) : '-'}`); await q.shot('later-' + params.name); log(`VERDICT ${(!!a?.ok) === expectCreated && (+now.worktrees > +was.worktrees) === expectCreated ? 'PASS' : 'FAIL'} ${t}`) }
    log('claude in the distro: ' + (user('command -v claude; true') || 'none')); await make('agent only on Windows, started later: refused before anything is made', { name: `later-${w}`, agentStartedLater: 'claude' }, false); await make('no agent named: created', { name: `none-${w}` }, true); linuxAgent(); await sleep(35000); await make('agent in the distro, started later: created', { name: `have-${w}`, agentStartedLater: 'claude' }, true); root('rm -f /usr/local/bin/claude'); return
  }
  if (mode === 'gitwin' || mode === 'gitbrief' || /^gitreal/.test(mode)) return gitWindow(repo, w, H, state, /^gitreal/.test(mode) ? mode.slice(3) : mode === 'gitbrief')
  if (mode === 'cli' || mode === 'leftover') {
    // #84129: typed in a terminal of the workspace on the host, as a user does it; each answer goes to a file so the screen can't cut it
    await js(`g().setActiveWorktree(A.id);await zz(4000);return 1`, { id: made.id }); await terminal(); const F = `/home/u/cli-${w}`
    const type = async (name, line, ms) => { await q.type(`${line} > ${F}-${name}.out 2> ${F}-${name}.err; echo $? > ${F}-${name}.exit`); await enter(); for (const t = Date.now(); Date.now() - t < ms; await sleep(2000)) if (root(`cat ${F}-${name}.exit 2>/dev/null; true`)) break; return { exit: root(`cat ${F}-${name}.exit 2>/dev/null; true`) || 'NOT ENDED', out: root(`cat ${F}-${name}.out; true`), err: root(`cat ${F}-${name}.err; true`) } }
    await type('name', 'O=$(command -v orca-ide || command -v orca); echo $O', 20000); const list = await type('list', '$O worktree list --json', 60000); log(`SETUP CLI, worktree list: exit ${list.exit} ${list.out.slice(0, 1500)} ${list.err.slice(0, 500)}`)
    let rows = []; try { const j = JSON.parse(list.out); rows = j.result?.worktrees ?? j.worktrees ?? [] } catch {} const row = rows.find((x) => x.path === `${H}/cw`); if (!row) throw new Error('SETUP: the CLI does not list the workspace'); const selector = row.selector ?? `id:${row.id}`; log('selector ' + selector)
    if (mode === 'leftover') return leftover({ made, repo, w, H, state, type, selector })
    for (const [name, json] of [['json', ' --json'], ['text', '']]) { const was = await state(), got = await type(name, `$O agent launch --agent claude --surface terminal --worktree '${selector}' --prompt "hi"${json}`, 150000); await sleep(10000); log(`RESULT agent launch${json}: exit ${got.exit}\n--- output\n${got.out}\n--- error output\n${got.err}\n---\n  before ${short(was)}\n  after  ${short(await state())}\n  tabs ${short(await js(`return (g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label])`))}`); await q.shot('cli-' + name) }
    return
  }
  root(`mkdir -p ${H}/grp && chown u ${H}/grp`)
  const group = (await rpc('projectGroup.create', { name: `grp-${w}`, parentPath: `${H}/grp` }))?.result?.group
  if (!group?.id) throw new Error('SETUP: no project group')
  const cases = (n) => [
    // Control: a new agent tab already refuses today, so this proves the setup.
    ['control, new agent tab', 'agent.launch', { agent: 'claude', surface: 'terminal', target: { kind: 'existing', worktree: `id:${made.id}` } }],
    ['workspace', 'worktree.create', { repo, name: `ws-${n}`, startupAgent: 'claude', startupPrompt: 'hi', activate: true }],
    ['draft', 'worktree.create', { repo, name: `draft-${n}`, startupDraft: 'look', createdWithAgent: 'claude' }],
    ['group folder', 'folderWorkspace.create', { projectGroupId: group.id, name: `folder-${n}`, startupAgent: 'claude', startupPrompt: 'hi' }],
    ['agent.launch into a group folder', 'agent.launch', { agent: 'claude', surface: 'terminal', prompt: { text: 'hi', delivery: 'submit' }, target: { kind: 'create-folder-workspace', create: { projectGroupId: group.id, name: `launch-${n}` } } }]
  ]
  const all = async (n) => {
    for (const [title, method, params] of cases(n)) {
      const before = await state(), answer = await step(`${n}: ${title}`, () => rpc(method, params)); await sleep(10000)
      log(`RESULT ${n}, ${title}: ${answer?.ok ? 'CREATED' : 'REFUSED ' + short(answer?.error ?? answer)}\n  before ${short(before)}\n  after  ${short(await state())}`)
      await q.shot(`${n}-${title}`.replace(/\W+/g, '-'))
    }
  }
  if (mode === 'small') {
    log(`SETUP CLI in the host's terminal: ${user('p=$(command -v orca-ide || command -v orca); echo "$p"; readlink -f "$p"; ls -d ~/.orca/bin ~/.orca-server* 2>/dev/null; true')}`)
    for (const [title, method, params] of [
      ['worktree.create', 'worktree.create', { repo, name: `ws-${w}`, startupAgent: 'claude', startupPrompt: 'hi', activate: true }],
      ['agent.launch, create-worktree', 'agent.launch', { agent: 'claude', surface: 'terminal', prompt: { text: 'hi', delivery: 'submit' }, target: { kind: 'create-worktree', create: { repo, name: `launch-${w}` } } }]
    ]) { const was = await state(), answer = await step(title, () => rpc(method, params)); await sleep(10000); log(`RESULT ${title}: ${answer?.ok ? 'CREATED' : 'REFUSED ' + short(answer?.error ?? answer, 2000)}\n  before ${short(was)}\n  after  ${short(await state())}`) }
  } else if (mode !== 'typed' && mode !== 'final') await all('windows-only')
  if (mode !== 'typed') {
  await js(`g().setActiveWorktree(A.id);await zz(4000);return 1`, { id: made.id }); await terminal()
  const before = await state(); await q.type(`$(command -v orca-ide || command -v orca) worktree create --name cli-${w} --agent claude --prompt hi`); await enter(); await sleep(20000)
  log(`RESULT windows-only, CLI: before ${short(before)} after ${short(await state())} screen ${short(await js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('').slice(-900)`))}`); await q.shot('windows-only-cli')
  }
  // added by qa77188: the New Workspace window with real clicks, once for the project and once for the group
  const DLG = `[...document.querySelectorAll('[role=dialog]')].find(e=>e.getClientRects().length)`
  // where the typed prompt still is, what the page says, and for the project: Claude is put into the distro and Retry pressed
  const where = (typed) => js(`const vis=e=>e.getClientRects().length;return {window:(${DLG})?.innerText.replace(/\\n+/g,' | ').slice(0,900)??'closed',typedInFields:[...document.querySelectorAll('textarea,input,[contenteditable=true]')].filter(vis).map(e=>e.value??e.innerText).filter(t=>t.includes(A.typed)),typedOnPage:document.body.innerText.includes(A.typed),reason:[...new Set(document.body.innerText.split('\\n').filter(x=>/only on Windows|Couldn.t create|not installed|Install it inside/i.test(x)))],buttons:[...document.querySelectorAll('button')].filter(vis).map(b=>b.innerText.trim()).filter(t=>/^(Retry|Try again|Edit|Back|Dismiss|Copy)/.test(t)),active:(g().activeWorktreeId||'').replace(/^.*?::/,''),tabs:(g().unifiedTabsByWorktree[g().activeWorktreeId]||[]).map(t=>[t.contentType,t.label])}`, { typed })
  async function afterCreate(title, typed, was) {
    const a = await where(typed), now = await state(); await q.shot(`typed-${title}-after`); log(`RESULT typed, ${title}: ${short(a, 2500)}\n  before ${short(was)}\n  after  ${short(now)}`)
    if (title === 'group') return
    linuxAgent(); log('claude in the distro now: ' + user('command -v claude')); const seen = () => root('cat /opt/qa-agent/claude-stand-in.jsonl.turns.log 2>/dev/null; true').split('\n').filter(Boolean).map((x) => x.slice(0, 260))
    log('Retry ' + await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^(Retry|Try again)$/.test(b.innerText.trim()))`))); await sleep(30000); await q.shot(`typed-${title}-retried`)
    const b = seen(); log(`RESULT typed, ${title}, after Claude was put into the distro and Retry pressed: agent started in the distro ${b.length > 0}; agent log ${short(b, 1500)}\n  page ${short(await where(typed), 2500)}\n  after ${short(await state())}`)
  }
  for (const [title, data] of (mode === 'final' ? [['group', { initialProjectGroupId: group.id }]] : mode === 'typed' ? [['group', { initialProjectGroupId: group.id }], ['project', { initialRepoId: repo }]] : [['project', { initialRepoId: repo }], ['group', { initialProjectGroupId: group.id }]])) {
    const was = await state(); await js(`g().openModal('new-workspace-composer',{...A.d,telemetrySource:'sidebar'});await zz(6000);return 1`, { d: data })
    const FIELD = `[...(${DLG}?.querySelectorAll('[data-contextual-tour-target=workspace-creation-agent] button')||[])].find(b=>b.innerText.trim())`, field = () => js(`return (${FIELD})?.innerText.replace(/\\n+/g,' | ')??'NO FIELD'`), POP = `[...document.querySelectorAll('[role=menu],[data-radix-popper-content-wrapper]')].filter(e=>e.getClientRects().length)`
    log(`window, ${title}: ${short(await js(`return ${DLG}?.innerText.replace(/\\n+/g,' | ')??'NO WINDOW'`), 1200)}`); const NAME = `[...(${DLG}?.querySelectorAll('input')||[])].find(e=>e.getClientRects().length&&/name/i.test(e.placeholder))`
    log('name ' + await q.click(q.rect(NAME))); await q.type(`win-${title}-${w}`); await sleep(1500)
    log(`agent field "${await field()}" ` + await q.click(q.rect(FIELD))); await sleep(6000); await q.shot(`window-${title}-agents`); log('list ' + short(await js(`return ${POP}.map(e=>e.innerText.replace(/\\n+/g,' | ')+' // tabs '+[...e.querySelectorAll('[role=tab]')].map(x=>(x.getAttribute('aria-label')||x.title||x.innerText)+(x.getAttribute('aria-disabled')||'')).join(', '))`), 2500))
    if (await js(`return document.activeElement?.tagName==='INPUT'&&${POP}.some(e=>e.contains(document.activeElement))`)) { await q.type('claude'); await sleep(2500); await q.shot(`window-${title}-search`); await enter(); await sleep(2000) }
    for (const pick of [`${POP}.flatMap(e=>[...e.querySelectorAll('[role=tab],[role=menuitem],[role=menuitemradio]')]).find(e=>/^Claude/.test((e.getAttribute('aria-label')||e.innerText).trim()))`, `${POP}.flatMap(e=>[...e.querySelectorAll('[role=option],[cmdk-item]')]).find(e=>e.getClientRects().length)`]) if (!/Claude/.test(await field()) && await js(`return ${POP}.length>0`)) { log('pick ' + await q.click(q.rect(pick))); await sleep(2500) }
    if (await js(`return ${POP}.length>0`)) { await q.esc(); await sleep(1000) }
    const chosen = await field(); await q.shot(`window-${title}-filled`); log(`agent field now "${chosen}", name "${await js(`return (${NAME})?.value??null`)}"`)
    if (!/Claude/.test(chosen)) { log(`RESULT New Workspace window, ${title}: NO RESULT, Claude could not be chosen`); await js(`g().closeModal();await zz(1000);return 1`); continue }
    // the window has no prompt field; the name is the only text a user types here
    const typed = `win-${title}-${w}`
    log('Create ' + await q.click(q.rect(`[...${DLG}.querySelectorAll('button')].find(b=>/^Create( |\\n|$)/.test(b.innerText.trim())&&!/more/i.test(b.innerText))`)))
    const said = new Set(); for (let i = 0; i < 40; i++) { for (const m of await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=alert]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))`).catch(() => [])) said.add(m); if (i === 12) await q.shot(`window-${title}-after`); await sleep(500) }
    log(`RESULT windows-only, New Workspace window, ${title}: messages ${short([...said], 1500)}\n  window now ${short(await js(`return ${DLG}?.innerText.replace(/\\n+/g,' | ')??'closed'`), 900)}\n  before ${short(was)}\n  after  ${short(await state())}`); if (mode === 'typed' || mode === 'final') await afterCreate(title, typed, was); await q.esc(); await sleep(1000); if (await js(`return !!${DLG}`)) await js(`g().closeModal();await zz(1000);return 1`)
  }
  if (mode === 'final') {
    // Claude turned off in the host's own settings: the name alone must not refuse the workspace
    const set = await rpc('settings.update', { disabledTuiAgents: ['claude'] }), now = (await rpc('settings.get'))?.result, off = now?.settings?.disabledTuiAgents ?? now?.disabledTuiAgents; log(`Claude turned off on the host: ${set?.ok ?? short(set)}, reads ${short(off)}`)
    const was = await state(), a = await rpc('worktree.create', { repo, name: `off-${w}`, createdWithAgent: 'claude' }); await sleep(8000); const after = await state()
    log(`VERDICT ${!off?.includes?.('claude') ? 'NO RESULT' : a?.ok && +after.worktrees === +was.worktrees + 1 ? 'PASS' : 'FAIL'} Claude turned off, created with only createdWithAgent: the workspace is created | ${short(a, 1200)} before ${short(was)} after ${short(after)}`); await q.shot('turned-off'); await rpc('settings.update', { disabledTuiAgents: [] }); return
  }
  if (mode === 'part1' || mode === 'small' || mode === 'typed') return
  linuxAgent()
  await all('in-the-distro')
  const started = await state()
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold('qarun')
  await step('start the same profile', () => q.startApp('winonly', OFF)); await sleep(12000)
  await openIt(user(`git -C ${H}/cw worktree list | grep ws-in-the-distro | cut -d' ' -f1`)); await sleep(15000)
  log(`RESULT resume after restart: before ${short(started)} after ${short(await state())}`); await q.shot('resume')
  root('rm -f /usr/local/bin/claude')
}
