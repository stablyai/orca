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
  await all('windows-only')
  await js(`g().setActiveWorktree(A.id);await zz(4000);return 1`, { id: made.id }); await terminal()
  const before = await state(); await q.type(`$(command -v orca-ide || command -v orca) worktree create --name cli-${w} --agent claude --prompt hi`); await enter(); await sleep(20000)
  log(`RESULT windows-only, CLI: before ${short(before)} after ${short(await state())} screen ${short(await js(`return [...document.querySelectorAll('.xterm')].filter(e=>e.offsetParent).map(e=>e.innerText).join('').slice(-900)`))}`); await q.shot('windows-only-cli')
  // added by qa77188: the New Workspace window with real clicks, once for the project and once for the group
  const DLG = `[...document.querySelectorAll('[role=dialog]')].find(e=>e.getClientRects().length)`
  for (const [title, data] of [['project', { initialRepoId: repo }], ['group', { initialProjectGroupId: group.id }]]) {
    const was = await state(); await js(`g().openModal('new-workspace-composer',{...A.d,telemetrySource:'sidebar'});await zz(5000);return 1`, { d: data }); const picker = `${DLG}?.querySelector('button[role=combobox][data-agent-combobox-root],[data-agent-combobox-root] [role=combobox]')||[...(${DLG}?.querySelectorAll('[role=combobox]')||[])].find(e=>/Claude|Agent|Terminal|Codex|None/i.test(e.innerText))`
    log(`window, ${title}: ${short(await js(`return ${DLG}?.innerText.replace(/\\n+/g,' | ')??'NO WINDOW'`), 1200)}`); log('agent list ' + await q.click(q.rect(`(${picker})`))); await sleep(2000); await q.shot(`window-${title}-agents`); log('Claude ' + await q.click(q.rect(`[...document.querySelectorAll('[role=option],[cmdk-item]')].find(e=>e.getClientRects().length&&/^Claude( Code)?$/.test(e.innerText.trim().split('\\n')[0]))`))); await sleep(2000)
    log('name ' + await q.click(q.rect(`${DLG}.querySelector('input[type=text],input:not([type]),textarea')`))); await q.type(`win-${title}-${w}`); await sleep(1500); await q.shot(`window-${title}-filled`); log('Create ' + await q.click(q.rect(`[...${DLG}.querySelectorAll('button')].find(b=>/^Create( |\\n|$)/.test(b.innerText.trim())&&!/more/i.test(b.innerText))`)))
    const said = new Set(); for (let i = 0; i < 40; i++) { for (const m of await js(`return [...document.querySelectorAll('[data-sonner-toast],[role=alert]')].filter(e=>e.getClientRects().length).map(e=>e.innerText.replace(/\\n+/g,' | ').slice(0,400))`).catch(() => [])) said.add(m); if (i === 12) await q.shot(`window-${title}-after`); await sleep(500) }
    log(`RESULT windows-only, New Workspace window, ${title}: messages ${short([...said], 1500)}\n  window now ${short(await js(`return ${DLG}?.innerText.replace(/\\n+/g,' | ')??'closed'`), 900)}\n  before ${short(was)}\n  after  ${short(await state())}`); await q.esc(); await sleep(1000); if (await js(`return !!${DLG}`)) await js(`g().closeModal();await zz(1000);return 1`)
  }
  if (mode === 'part1') return
  linuxAgent()
  await all('in-the-distro')
  const started = await state()
  await step('quit', () => q.quitApp()); await q.killApp().catch(() => ''); q.hold('qarun')
  await step('start the same profile', () => q.startApp('winonly', OFF)); await sleep(12000)
  await openIt(user(`git -C ${H}/cw worktree list | grep ws-in-the-distro | cut -d' ' -f1`)); await sleep(15000)
  log(`RESULT resume after restart: before ${short(started)} after ${short(await state())}`); await q.shot('resume')
  root('rm -f /usr/local/bin/claude')
}
