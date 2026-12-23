import { setTimeout as delay } from 'node:timers/promises'
import {
  EngineError,
  type EngineContext,
  type RunnerHost,
  type RunOutcome,
  type RunRequest,
  type SessionState
} from '../../contracts'
import { stopSessionLeftovers } from '../leftover-processes'
import { keepResult } from '../session-usage'
import { askOwner, endWaits, recordCalls } from '../waiting-agent'
import { answerOf } from './agent-answer'
import { cleanupSession } from './cleanup-session'
import { writeLaunchFiles } from '../launch-files'
import { deliverRun, unconfirmedRun } from './deliver-branch'
import { catchUpWithRemote, existingTicketBranch, onTicketBranch } from './git-workspace'
import { createOrcaCli, defaultOrcaCli, defaultQuiboUserDataPath, type Exec } from './orca-cli'
import { rememberPaneSession, type FindPaneSession } from './pane-session'
import { requirePrompt } from './require-prompt'
import { orcaRunnerOptions } from './runner-options'
import { createSessionRecords, type SessionRecord } from './session-records'
import { agentRows, inspect, probeTerminal, readTail } from './session-inspection'
import { sessionId, sessionRun } from './session-id'
import { agentOf, stateOf, ticketBranch, ticketSlug, toSession } from './session-view'
import { crashedRun, interruptedRun, waitingRun } from './agent-question'
import { usageLimitOutcome } from './usage-limit-message'
import { preparedPrompt, type RunWorkspace } from './workspace-dependencies'

export function createOrcaRunnerWith(
  context: Pick<EngineContext, 'config'> & {
    definitions: Pick<EngineContext['definitions'], 'enabled'>
  },
  exec: Exec,
  findPaneSession: FindPaneSession = async () => null
): RunnerHost {
  const settling = new Map<string, Promise<RunOutcome | null>>()
  // Claim checks cannot be persisted, so only this process's own runs can push.
  const claimChecks = new Map<string, RunRequest>()

  function setup() {
    const options = orcaRunnerOptions.parse(context.config.options.orcaRunner)
    const userDataPath =
      options.userDataPath || process.env.ORCA_USER_DATA_PATH || defaultQuiboUserDataPath()
    return {
      options,
      userDataPath,
      records: createSessionRecords(options.stateDir),
      cli: createOrcaCli(options.cliPath ?? defaultOrcaCli(), exec, userDataPath)
    }
  }

  async function probe(record: SessionRecord): Promise<SessionState> {
    if (record.closed) {
      return 'dead'
    }
    try {
      return await probeTerminal(setup().cli, record)
    } catch {
      return 'cannot-tell'
    }
  }

  const rememberSession = (record: SessionRecord) =>
    rememberPaneSession(setup(), record, findPaneSession)

  async function close(record: SessionRecord): Promise<void> {
    const { cli, records } = setup()
    if (!record.closed && record.terminalHandle) {
      await cli.closeTerminal(record.terminalHandle)
      record.closed = true
      await records.write(record)
    }
  }

  const stopLeftovers = (record: SessionRecord | null) =>
    stopSessionLeftovers(record, { exec, records: setup().records, probe })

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
    const { ticket, project } = request
    const { cli, options } = setup()
    const base = {
      id: sessionId('orca', request),
      ticketId: ticket.id,
      run: sessionRun(request)
    }
    const location = project.repo ?? project.folder
    if (!location) {
      throw new EngineError('invalid', 'the project has no repository or folder')
    }
    const kind = project.repo ? 'repo' : 'folder'
    const earlier = await releaseEarlier(ticket.id)
    await cli.addRepo(location, project.repo ? 'git' : 'folder')

    async function launchIn(workspace: RunWorkspace): Promise<SessionRecord> {
      const prompt = await preparedPrompt(exec, request, workspace)
      await writeLaunchFiles(exec, workspace.path, await context.definitions.enabled())
      const launched = await cli.launchAgent(workspace.selector, options.agent, prompt)
      const { outcome, worktreeId } = launched
      await requirePrompt(cli, launched.prompt?.outcome, outcome.handle)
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
      await catchUpWithRemote(exec, existing.path, options.remote, branch, request)
      return launchIn({ selector: `id:${existing.id}`, path: existing.path, branch })
    }
    if (listed.truncated) {
      throw new EngineError('invalid', 'too many worktrees to tell whether the ticket has one')
    }
    // A relaunch after cleanup continues the pushed branch and its pull request.
    const earlierWork = await existingTicketBranch(exec, location, options.remote, branch)
    // Created without an agent, so the definitions are in place before one starts.
    const created = await cli.createWorktree({
      repoPath: location,
      name: `quibo-${ticketSlug(ticket)}`,
      branch,
      baseBranch: earlierWork ?? options.baseBranch,
      setup: options.setup
    })
    const made =
      created.worktree ??
      (await cli.worktrees(location)).worktrees.find(
        (entry) => entry.branch.replace(/^refs\/heads\//, '') === branch
      )
    if (!made) {
      throw new EngineError('invalid', 'the new worktree could not be read')
    }
    const madeBranch = await onTicketBranch(exec, made, branch, earlierWork)
    return launchIn({
      selector: `id:${made.id}`,
      path: made.path,
      branch: madeBranch,
      setupMayRun: options.setup !== 'skip'
    })
  }

  async function finish(record: SessionRecord, summary: string): Promise<RunOutcome> {
    const request = claimChecks.get(record.id)
    if (record.kind === 'folder' || !record.branch) {
      return { kind: 'done', cost: 0, summary }
    }
    if (!request || !(await request.holdsClaim())) {
      return unconfirmedRun(summary, 0)
    }
    return deliverRun(exec, {
      workspacePath: record.workspacePath,
      branch: record.branch,
      options: setup().options,
      ticket: request.ticket,
      step: request.step,
      summary,
      cost: 0
    })
  }

  /** Null while the run is still going, or while nothing can be proven. */
  async function settle(record: SessionRecord): Promise<RunOutcome | null> {
    const state = await probe(record)
    const worktrees = await agentRows(setup().cli)
    if (!worktrees) {
      return null
    }
    const agent = agentOf(worktrees, record)
    const limited = usageLimitOutcome(
      agent?.lastAssistantMessage ?? '',
      new Date(),
      setup().options.hostTimeZone
    )
    if (limited && ['done', 'blocked', 'waiting'].includes(agent!.state)) {
      return limited
    }
    if (agent?.state === 'done' && (agent.prompt || agent.lastAssistantMessage)) {
      return agent.interrupted
        ? interruptedRun(agent)
        : finish(record, agent.lastAssistantMessage ?? '')
    }
    if (agent?.state === 'blocked' || agent?.state === 'waiting') {
      // Nothing can answer an exited terminal.
      return state === 'dead' ? waitingRun(agent) : askOwner(setup(), record, agent)
    }
    if (agent) {
      await endWaits(setup(), record)
    }
    return state === 'dead' ? crashedRun(agent) : null
  }

  /** Concurrent callers share one settle so the branch is pushed once. */
  function settleOnce(record: SessionRecord): Promise<RunOutcome | null> {
    const running = settling.get(record.id)
    if (running) {
      return running
    }
    const { records, options } = setup()
    const attempt = rememberSession(record)
      .then(() => settle(record))
      .then((result) => result && keepResult(records, record, result, 'orca', options.agent))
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
      const startedAt = Date.now()
      const record = { ...(await launch(request)), startedAt }
      await records.write(record)
      claimChecks.set(record.id, request)
      return toSession(record)
    },

    async adopt(request) {
      const record = await setup().records.read(sessionId('orca', request))
      if (!record || record.cleaned) {
        return null
      }
      // Held in memory only, and without it finished work is never pushed.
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

    ...recordCalls(setup, 'orca', async (record) =>
      answerOf(await probe(record), await agentRows(setup().cli), record)
    ),

    async state(session) {
      const record = await setup().records.read(session.id)
      return record ? probe(record) : 'cannot-tell'
    },

    async inspect(session) {
      const record = await setup().records.read(session.id)
      return record ? inspect(setup().cli, record) : { workspace: 'unknown', lastProgressAt: null }
    },

    async tail(session) {
      return readTail(setup().cli, await setup().records.read(session.id))
    },

    async sessions() {
      return (await setup().records.all()).filter((record) => !record.cleaned).map(toSession)
    },

    async stopLeftovers(session) {
      await stopLeftovers(await setup().records.read(session.id))
    },

    async stop(session) {
      const { records, options } = setup()
      const record = await records.read(session.id)
      if (!record) {
        throw new EngineError('not-found', `unknown session ${session.id}`)
      }
      await rememberSession(record)
      if ((await probe(record)) !== 'dead') {
        if (!record.terminalHandle) {
          throw new EngineError('offline', 'cannot confirm the agent stopped')
        }
        await close(record)
      }
      const stopped: RunOutcome = { kind: 'crash', cost: 0, reason: 'stopped' }
      await keepResult(records, record, stopped, 'orca', options.agent)
      await stopLeftovers(record)
    },

    cleanup: (session) => cleanupSession(session, { ...setup(), exec, probe, close })
  }
}
