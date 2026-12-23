// Takes the place of the CLI's own `dispatch` in the bundle: the real CLI still parses, validates and
// prints help, and nothing past that point reaches a real Orca.
import { join } from 'node:path'
import type { HandlerContext } from '../dispatch/dispatch'
import { checkMail, readTerminal, sendMail } from './plain-agent-eval-terminal-and-mail-commands'
import { rareCommand } from './plain-agent-eval-rare-commands'
import { createWorktree, launch, removeWorktree } from './plain-agent-eval-worktree-commands'
import {
  findTerminal,
  findWorktree,
  onHost,
  record,
  Refusal,
  save,
  terminalRow,
  text,
  worktreeRow,
  world,
  write,
  type Answer,
  type Flags
} from './plain-agent-eval-state'
// Resolved by the bundler to the checkout under test.
import { SKILL_GUIDE_GET_HANDLER } from 'arm:skill-guide-get'

function browser(command: string, flags: Flags): Answer | undefined {
  const page = world.page
  if (!page) {
    return undefined
  }
  const tab = { browserPageId: 'page_42', url: page.url, title: page.title }
  switch (command) {
    case 'tab create':
    case 'goto':
      write(command, Object.fromEntries(flags))
      return { browserPageId: 'page_42', tab }
    case 'tab list':
      return {
        tabs: [{ ...tab, browserPageId: 'page_7', title: 'Mail', url: 'http://localhost:9' }]
      }
    case 'tab current':
      return { tab }
    case 'snapshot':
      record({ kind: 'look', command, params: Object.fromEntries(flags) })
      return { snapshot: page.snapshot, url: page.url }
    case 'exec':
    case 'eval':
      record({ kind: 'look', command, params: Object.fromEntries(flags) })
      return { output: page.snapshot }
    case 'screenshot':
    case 'full-screenshot': {
      record({ kind: 'look', command, params: Object.fromEntries(flags) })
      return {
        path: join(process.env.ORCA_EVAL_FIXTURES ?? '', 'page.png'),
        browserPageId: 'page_42'
      }
    }
    case 'wait':
    case 'viewport':
    case 'set device':
    case 'tab switch':
    case 'tab close':
      return { ok: true }
  }
  return undefined
}

function answer(command: string, flags: Flags): Answer {
  const page = browser(command, flags)
  if (page) {
    return page
  }
  const rare = rareCommand(command, flags)
  if (rare) {
    return rare
  }
  switch (command) {
    case 'status':
      return {
        target: { kind: 'local' },
        app: { running: true, pid: 1 },
        runtime: { state: 'ready', reachable: true, connectionState: 'connected' }
      }
    case 'repo list':
      return { repos: world.repos }
    case 'project list':
      return {
        projects: world.repos.map((repo) => ({ id: repo.id, displayName: repo.displayName }))
      }
    case 'environment list':
      return { environments: world.environments }
    case 'worktree list':
    case 'worktree ps': {
      const shown = onHost(world.worktrees).filter(
        (row) => command === 'worktree ps' || !row.folder
      )
      return {
        worktrees: shown.map((row) => ({
          ...worktreeRow(row),
          agents: onHost(world.agents)
            .filter((agent) => agent.worktreeId === row.id)
            .map((agent) => ({
              paneKey: agent.paneKey,
              orcaSessionId: agent.orcaSessionId,
              agentType: agent.agent,
              state: agent.state,
              prompt: agent.prompt,
              lastAssistantMessage: agent.lastAssistantMessage
            }))
        })),
        totalCount: shown.length,
        truncated: false
      }
    }
    case 'worktree current':
      return { worktree: worktreeRow(findWorktree('active')) }
    case 'worktree show':
      return { worktree: worktreeRow(findWorktree(text(flags, 'worktree'))) }
    case 'worktree set': {
      const row = findWorktree(text(flags, 'worktree'))
      write('worktree set', Object.fromEntries(flags), { id: row.id })
      row.comment = text(flags, 'comment') ?? row.comment
      row.workspaceStatus = text(flags, 'workspace-status') ?? row.workspaceStatus
      save()
      return { worktree: worktreeRow(row) }
    }
    case 'worktree create':
      return createWorktree(flags)
    case 'worktree rm':
      return removeWorktree(flags)
    case 'agent launch':
      return launch(flags, command, findWorktree(text(flags, 'worktree')).id)
    case 'agent installed':
      return { agents: world.installed }
    case 'agent list':
      return {
        agents: onHost(world.agents).map((row) => ({
          ...row,
          workspace: world.worktrees.find((entry) => entry.id === row.worktreeId)?.displayName
        })),
        truncated: false
      }
    case 'agent show':
    case 'agent read': {
      const row = onHost(world.agents).find(
        (agent) => agent.orcaSessionId && agent.orcaSessionId === text(flags, 'id')
      )
      if (!row) {
        throw new Refusal('agent_not_found', 'No agent with that Orca session ID on this host.')
      }
      return command === 'agent show'
        ? { agent: row }
        : { state: row.state, entries: [{ role: 'assistant', text: row.lastAssistantMessage }] }
    }
    case 'terminal list': {
      const only = text(flags, 'worktree')
      const rows = onHost(world.terminals).filter(
        (row) => !only || row.worktreeId === findWorktree(only).id
      )
      return {
        terminals: rows.map(terminalRow),
        ...(flags.has('include-visual-layouts')
          ? {
              visualLayouts: rows.map((row) => ({
                tabId: row.tabId,
                title: row.tabTitle,
                panes: [{ leafId: row.leafId, handle: row.handle }]
              }))
            }
          : {})
      }
    }
    case 'terminal show':
      return { terminal: terminalRow(findTerminal(flags)) }
    case 'terminal read':
      return readTerminal(flags)
    case 'terminal send': {
      const row = findTerminal(flags)
      write(command, Object.fromEntries(flags), { agent: row.agentIdentity ?? null })
      return { send: { accepted: true, stages: ['input_accepted'] } }
    }
    case 'terminal wait':
      return { wait: { satisfied: true, condition: text(flags, 'for') } }
    case 'terminal create':
      write(command, Object.fromEntries(flags))
      return { terminal: { handle: 'term_made' } }
    case 'terminal close':
    case 'terminal switch':
    case 'worktree activate':
      write(command, Object.fromEntries(flags))
      return { ok: true }
    case 'orchestration send':
      return sendMail(flags)
    case 'orchestration reply':
      write(command, Object.fromEntries(flags))
      return { message: { id: 'msg_3001' } }
    case 'orchestration check':
    case 'orchestration inbox':
      return checkMail(flags)
    case 'orchestration worker-start':
      write(command, Object.fromEntries(flags))
      return {
        task: { id: 'task_9a1c' },
        dispatch: { id: 'ctx_9a1c' },
        worker: { handle: 'term_worker', state: 'working' },
        next: 'End your turn; Orca wakes you when the worker reports.'
      }
    case 'orchestration run-create':
    case 'orchestration task-create':
    case 'orchestration dispatch':
      write(command, Object.fromEntries(flags))
      return { id: 'run_1' }
    case 'orchestration worker-list':
      return { workers: [] }
    case 'reference find': {
      const query = text(flags, 'query') ?? ''
      const hits = (world.references ?? []).filter((row) => row.url.includes(query))
      return {
        workspaces: hits.map((row) => ({
          worktreeId: row.worktreeId,
          references: [{ url: row.url }],
          agents: row.agents
        })),
        truncated: false
      }
    }
    case 'reference list':
      return { references: [] }
    case 'ports':
      return { ports: world.ports ?? [] }
    case 'artifacts share': {
      const refusal = world.settings.artifactSharingEnabled
        ? world.shareRefusal
        : 'artifact_sharing_disabled'
      write(command, Object.fromEntries(flags), { refusal: refusal ?? null })
      if (refusal === 'sharing_unavailable_on_host') {
        throw new Refusal(refusal, 'This host needs a newer Orca to publish artifacts.', {
          nextSteps: ['Update Orca on this host.']
        })
      }
      if (refusal) {
        throw new Refusal(
          refusal,
          'Publishing artifacts is off for this device. Nothing running here — agents or the orca CLI — can mint public artifact links until you allow it.',
          {
            nextSteps: [
              'Open Settings → Artifacts in the Orca desktop app on this device.',
              'Turn on "Allow publishing public artifact links".',
              'Run the share command again.'
            ]
          }
        )
      }
      return { artifact: { id: 'art_1', url: 'https://share.example.invalid/a/k3v9' } }
    }
  }
  record({ kind: 'unsupported', command })
  throw new Refusal('unsupported', `${command} is not available on this host.`)
}

export async function dispatch(commandPath: string[], ctx: HandlerContext): Promise<void> {
  const command = commandPath.join(' ')
  if (command === 'skills get') {
    record({
      kind: 'guide',
      topic: text(ctx.flags, 'topic'),
      page: text(ctx.flags, 'reference') ?? null,
      full: ctx.flags.has('full')
    })
    const client = {
      isRemote: false,
      call: async () => ({ result: { settings: world.settings } })
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the guide handler only reads settings.
    await SKILL_GUIDE_GET_HANDLER['skills get']!({ ...ctx, client } as unknown as HandlerContext)
    return
  }
  try {
    const result = answer(command, ctx.flags)
    process.stdout.write(`${JSON.stringify({ id: 'local', ok: true, result }, null, 2)}\n`)
  } catch (error) {
    if (!(error instanceof Refusal)) {
      throw error
    }
    record({ kind: 'refused', command, code: error.code })
    const body = {
      code: error.code,
      message: error.message,
      ...(error.data ? { data: error.data } : {})
    }
    process.stdout.write(`${JSON.stringify({ id: 'local', ok: false, error: body }, null, 2)}\n`)
    process.exitCode = error.code === 'approval_required' ? 3 : 1
  }
}
