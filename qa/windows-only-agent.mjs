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
  if (mode === 'cli') {
    // #84129: typed in a terminal of the workspace on the host, as a user does it; each answer goes to a file so the screen can't cut it
    await js(`g().setActiveWorktree(A.id);await zz(4000);return 1`, { id: made.id }); await terminal(); const F = `/home/u/cli-${w}`
    const type = async (name, line, ms) => { await q.type(`${line} > ${F}-${name}.out 2> ${F}-${name}.err; echo $? > ${F}-${name}.exit`); await enter(); for (const t = Date.now(); Date.now() - t < ms; await sleep(2000)) if (root(`cat ${F}-${name}.exit 2>/dev/null`)) break; return { exit: root(`cat ${F}-${name}.exit 2>/dev/null`) || 'NOT ENDED', out: root(`cat ${F}-${name}.out`), err: root(`cat ${F}-${name}.err`) } }
    await type('name', 'O=$(command -v orca-ide || command -v orca); echo $O', 20000); const list = await type('list', '$O worktree list --json', 60000); log(`SETUP CLI, worktree list: exit ${list.exit} ${list.out.slice(0, 1500)} ${list.err.slice(0, 500)}`)
    let rows = []; try { const j = JSON.parse(list.out); rows = j.result?.worktrees ?? j.worktrees ?? [] } catch {} const row = rows.find((x) => x.path === `${H}/cw`); if (!row) throw new Error('SETUP: the CLI does not list the workspace'); const selector = row.selector ?? `id:${row.id}`; log('selector ' + selector)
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
  } else if (mode !== 'typed') await all('windows-only')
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
    linuxAgent(); log('claude in the distro now: ' + user('command -v claude')); const seen = () => root('cat /opt/qa-agent/claude-stand-in.jsonl.turns.log 2>/dev/null').split('\n').filter(Boolean).map((x) => x.slice(0, 260))
    log('Retry ' + await q.click(q.rect(`[...document.querySelectorAll('button')].find(b=>b.getClientRects().length&&/^(Retry|Try again)$/.test(b.innerText.trim()))`))); await sleep(30000); await q.shot(`typed-${title}-retried`)
    const b = seen(); log(`RESULT typed, ${title}, after Claude was put into the distro and Retry pressed: the agent got the typed prompt ${b.some((x) => x.includes(typed))}; agent log ${short(b, 1500)}\n  page ${short(await where(typed), 2500)}\n  after ${short(await state())}`)
  }
  for (const [title, data] of (mode === 'typed' ? [['group', { initialProjectGroupId: group.id }], ['project', { initialRepoId: repo }]] : [['project', { initialRepoId: repo }], ['group', { initialProjectGroupId: group.id }]])) {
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
    const typed = `turn-1 edit-${title}`, FIELDS = `[...${DLG}.querySelectorAll('textarea,[contenteditable=true]')].filter(e=>e.getClientRects().length)`
    if (mode === 'typed') { log('prompt field ' + await q.click(q.rect(`${FIELDS}[0]`))); await q.type(typed); await sleep(1500); log('typed ' + short(await js(`return ${FIELDS}.map(e=>e.value??e.innerText)`))); await q.shot(`window-${title}-typed`); if (!short(await js(`return ${FIELDS}.map(e=>e.value??e.innerText)`)).includes(typed)) { log(`RESULT typed, ${title}: NO RESULT, the prompt was not typed`); await js(`g().closeModal();await zz(1000);return 1`); continue } }
    log('Create ' + await q.click(q.rect(`[...${DLG}.querySelectorAll('button')].find(b=>/^Create( |\\n|$)/.test(b.innerText.trim())&&!/more/i.test(b.innerText))`)))
    const said = new Set(); for (let i = 0; i < 40; i++) { for (const m of await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=alert]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))`).catch(() => [])) said.add(m); if (i === 12) await q.shot(`window-${title}-after`); await sleep(500) }
    log(`RESULT windows-only, New Workspace window, ${title}: messages ${short([...said], 1500)}\n  window now ${short(await js(`return ${DLG}?.innerText.replace(/\\n+/g,' | ')??'closed'`), 900)}\n  before ${short(was)}\n  after  ${short(await state())}`); if (mode === 'typed') await afterCreate(title, typed, was); await q.esc(); await sleep(1000); if (await js(`return !!${DLG}`)) await js(`g().closeModal();await zz(1000);return 1`)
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
