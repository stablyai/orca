import { setTimeout as delay } from 'node:timers/promises'
import {
  EngineError,
  type EngineContext,
  type RunnerHost,
  type RunOutcome,
  type RunRequest,
  type SessionState
} from '../../contracts'
import { isFullyPushed, pushBranch } from './git-workspace'
import { createOrcaCli, defaultOrcaCli, type Exec } from './orca-cli'
import { orcaRunnerOptions } from './runner-options'
import { createSessionRecords, type SessionRecord } from './session-records'
import { inspect } from './session-inspection'
import { promptFor, stateOf, ticketBranch, ticketSlug, toSession } from './session-view'

export function createOrcaRunnerWith(
  context: Pick<EngineContext, 'config'>,
  exec: Exec
): RunnerHost {
  const settling = new Map<string, Promise<RunOutcome | null>>()
  // Claim checks cannot be persisted, so only this process's own runs can push.
  const claimChecks = new Map<string, RunRequest>()

  function setup() {
    const options = orcaRunnerOptions.parse(context.config.options.orcaRunner)
    return {
      options,
      records: createSessionRecords(options.stateDir),
      cli: createOrcaCli(options.cliPath ?? defaultOrcaCli(), exec)
    }
  }

  async function probe(record: SessionRecord): Promise<SessionState> {
    if (record.closed) {
      return 'dead'
    }
    try {
      const { terminals } = await setup().cli.terminals()
      return stateOf(terminals.find((entry) => entry.handle === record.terminalHandle))
    } catch {
      return 'cannot-tell'
    }
  }

  async function close(record: SessionRecord): Promise<void> {
    const { cli, records } = setup()
    if (!record.closed && record.terminalHandle) {
      await cli.closeTerminal(record.terminalHandle)
      record.closed = true
      await records.write(record)
    }
  }

  /** Refuses unless any earlier agent in this ticket's workspace is finished or proven gone. */
  async function releaseEarlier(ticketId: string): Promise<SessionRecord | null> {
    let reusable: SessionRecord | null = null
    for (const record of await setup().records.all()) {
      if (record.ticketId !== ticketId || record.cleaned) {
        continue
      }
      const state = await probe(record)
      if (state !== 'dead') {
        if (!record.result) {
          throw new EngineError('invalid', `an earlier agent for this ticket is ${state}`)
        }
        await close(record)
      }
      reusable = record
    }
    return reusable
  }

  async function launch(request: RunRequest): Promise<SessionRecord> {
    const { ticket, project, step, claimNumber } = request
    const { cli, options } = setup()
    const base = {
      id: `orca-${ticket.id}-${claimNumber}-${step.name}`,
      ticketId: ticket.id
    }
    const location = project.repo ?? project.folder
    if (!location) {
      throw new EngineError('invalid', 'the project has no repository or folder')
    }
    const kind = project.repo ? 'repo' : 'folder'
    const earlier = await releaseEarlier(ticket.id)
    await cli.addRepo(location, project.repo ? 'git' : 'folder')
    const prompt = promptFor(request)

    async function launchIn(workspace: {
      selector: string
      path: string
      branch: string | null
    }): Promise<SessionRecord> {
      const launched = await cli.launchAgent(workspace.selector, options.agent, prompt)
      const { outcome, worktreeId } = launched
      await requirePrompt(launched.prompt?.outcome, outcome.handle)
      return {
        ...base,
        kind,
        workspacePath: workspace.path,
        worktreeId,
        branch: workspace.branch,
        terminalHandle: outcome.handle,
        paneKey: outcome.paneKey ?? null
      }
    }

    if (kind === 'folder') {
      return launchIn({ selector: `path:${location}`, path: location, branch: null })
    }
    const listed = await cli.worktrees(location)
    const branch = earlier?.branch ?? ticketBranch(ticket)
    const existing = listed.worktrees.find(
      (entry) => entry.branch.replace(/^refs\/heads\//, '') === branch
    )
    if (existing) {
      const { terminals, truncated } = await cli.terminals()
      const occupied = terminals.some(
        (entry) => entry.worktreeId === existing.id && stateOf(entry) !== 'dead'
      )
      // A lost record leaves no other way to know whether an agent is still in there.
      if (!earlier && (truncated || occupied)) {
        throw new EngineError('invalid', 'the ticket worktree may still have a running agent')
      }
      return launchIn({ selector: `id:${existing.id}`, path: existing.path, branch })
    }
    if (listed.truncated) {
      throw new EngineError('invalid', 'too many worktrees to tell whether the ticket has one')
    }
    const created = await cli.createWorktree({
      repoPath: location,
      name: `quibo-${ticketSlug(ticket)}`,
      branch,
      baseBranch: options.baseBranch,
      agent: options.agent,
      prompt,
      setup: options.setup
    })
    const handle =
      created.launch?.outcome.handle ??
      created.agentTerminalHandle ??
      created.startupTerminal?.handle ??
      null
    await requirePrompt(created.launch?.prompt?.outcome, handle)
    const made =
      created.worktree ??
      (await cli.worktrees(location)).worktrees.find(
        (entry) => entry.id === created.launch?.worktreeId
      )
    if (!made) {
      throw new EngineError('invalid', 'the agent started but its worktree could not be read')
    }
    return {
      ...base,
      kind,
      workspacePath: made.path,
      worktreeId: made.id,
      branch: made.branch.replace(/^refs\/heads\//, ''),
      terminalHandle: handle,
      paneKey: created.launch?.outcome.paneKey ?? created.startupTerminal?.paneKey ?? null
    }
  }

  /** An agent left without its prompt would idle as `live` for ever. */
  async function requirePrompt(delivery: string | undefined, handle: string | null) {
    if (delivery !== 'not-delivered') {
      return
    }
    if (handle) {
      await setup().cli.closeTerminal(handle)
    }
    throw new EngineError('invalid', 'Orca started the agent but did not deliver its prompt')
  }

  async function finish(record: SessionRecord, summary: string): Promise<RunOutcome> {
    const request = claimChecks.get(record.id)
    const { options } = setup()
    if (record.kind === 'folder' || !record.branch) {
      return { kind: 'done', cost: 0, summary }
    }
    if (!request || !(await request.holdsClaim())) {
      return { kind: 'unknown', cost: 0, reason: 'finished but not pushed: claim not confirmed' }
    }
    const pushed = await pushBranch(exec, record.workspacePath, options.remote, record.branch)
    return pushed
      ? { kind: 'done', cost: 0, summary }
      : { kind: 'blocked', cost: 0, reason: 'the ticket branch could not be pushed' }
  }

  /** Null while the run is still going, or while nothing can be proven. */
  async function settle(record: SessionRecord): Promise<RunOutcome | null> {
    const state = await probe(record)
    const listed = await setup()
      .cli.agents()
      .catch(() => null)
    if (!listed) {
      return null
    }
    const agent = listed.worktrees
      .find((entry) => entry.worktreeId === record.worktreeId)
      ?.agents.find(
        (entry) =>
          !entry.restoredUnconfirmed &&
          (entry.address === record.terminalHandle || entry.paneKey === record.paneKey)
      )
    if (agent?.state === 'done' && (agent.prompt || agent.lastAssistantMessage)) {
      return agent.interrupted
        ? { kind: 'blocked', cost: 0, reason: 'the agent was interrupted' }
        : finish(record, agent.lastAssistantMessage ?? '')
    }
    if (agent?.state === 'blocked' || agent?.state === 'waiting') {
      return { kind: 'blocked', cost: 0, reason: agent.lastAssistantMessage ?? 'needs input' }
    }
    return state === 'dead'
      ? { kind: 'crash', cost: 0, reason: 'the agent terminal exited before finishing' }
      : null
  }

  /** Concurrent callers share one settle so the branch is pushed once. */
  function settleOnce(record: SessionRecord): Promise<RunOutcome | null> {
    const running = settling.get(record.id)
    if (running) {
      return running
    }
    const { records } = setup()
    const attempt = settle(record)
      .then(async (result) => {
        const latest = (await records.read(record.id)) ?? record
        if (result && !latest.result) {
          await records.write({ ...latest, result })
        }
        return latest.result ?? result
      })
      .finally(() => settling.delete(record.id))
    settling.set(record.id, attempt)
    return attempt
  }

  return {
    async start(request) {
      const { records } = setup()
      if (!(await request.holdsClaim())) {
        throw new EngineError('claim-lost', 'the claim is no longer held')
      }
      const record = await launch(request)
      await records.write(record)
      claimChecks.set(record.id, request)
      return toSession(record)
    },

    async outcome(session) {
      const { records, options } = setup()
      for (;;) {
        const record = await records.read(session.id)
        if (!record) {
          throw new EngineError('not-found', `unknown session ${session.id}`)
        }
        if (record.result) {
          return record.result
        }
        const result = await settleOnce(record)
        if (result) {
          return result
        }
        await delay(options.pollMs)
      }
    },

    async state(session) {
      const record = await setup().records.read(session.id)
      return record ? probe(record) : 'cannot-tell'
    },

    async inspect(session) {
      const record = await setup().records.read(session.id)
      return record ? inspect(setup().cli, record) : { workspace: 'unknown', lastProgressAt: null }
    },

    async sessions() {
      const records = await setup().records.all()
      return records.filter((record) => !record.cleaned).map(toSession)
    },

    async stop(session) {
      const { records } = setup()
      const record = await records.read(session.id)
      if (!record) {
        throw new EngineError('not-found', `unknown session ${session.id}`)
      }
      if ((await probe(record)) !== 'dead') {
        if (!record.terminalHandle) {
          throw new EngineError('offline', 'cannot confirm the agent stopped')
        }
        await close(record)
      }
      await records.write({
        ...record,
        result: record.result ?? { kind: 'crash', cost: 0, reason: 'stopped' }
      })
    },

    async cleanup(session) {
      const { cli, records } = setup()
      const record = await records.read(session.id)
      if (!record || record.cleaned) {
        return
      }
      const state = await probe(record)
      if (state !== 'dead') {
        if (!record.result || state === 'cannot-tell') {
          return
        }
        await close(record)
      }
      if (record.kind === 'repo') {
        if (!(await isFullyPushed(exec, record.workspacePath))) {
          return
        }
        // No --force: Orca refuses when it cannot prove the workspace is idle and clean.
        await cli.removeWorktree(record.worktreeId)
      }
      await records.write({ ...record, cleaned: true })
    }
  }
}
