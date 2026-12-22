import { createHash } from 'node:crypto'
import { join } from 'node:path'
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
import { endPermissionWait, mayStillClear } from '../permission-grace'
import { keepResult, runUsageOf } from '../session-usage'
import { waitingRun } from '../orca/agent-question'
import { writeDefinitions } from '../orca/definition-files'
import { deliverRun, unconfirmedRun } from '../orca/deliver-branch'
import { workspaceOf } from '../orca/session-inspection'
import { createSessionRecords, type SessionRecord } from '../orca/session-records'
import { ticketBranch, ticketSlug, toSession } from '../orca/session-view'
import { preparedPrompt } from '../orca/workspace-dependencies'
import { rememberAgentSession, reportOf } from './agent-session'
import { cleanupSession } from './cleanup-session'
import { createHerdrCli, type AgentRow, type HerdrExec } from './herdr-cli'
import { herdrRunnerOptions } from './runner-options'
import { isInside, ticketWorktree } from './worktree'

const TAIL_LINES = 200

const sessionId = ({ ticket, claimNumber, step }: RunRequest) =>
  `herdr-${ticket.id}-${claimNumber}-${step.name}`

// Herdr names are short and restricted, and this one has to survive an engine restart.
const agentName = (id: string) =>
  `quibo-${createHash('sha256').update(id).digest('hex').slice(0, 16)}`

export function createHerdrRunnerWith(
  context: Pick<EngineContext, 'config'> & {
    definitions: Pick<EngineContext['definitions'], 'enabled'>
  },
  exec: HerdrExec
): RunnerHost {
  const settling = new Map<string, Promise<RunOutcome | null>>()
  // Claim checks cannot be persisted, so only this process's own runs can push.
  const claimChecks = new Map<string, RunRequest>()

  function setup() {
    const options = herdrRunnerOptions.parse(context.config.options.herdrRunner)
    const program = options.cliPath ?? (process.env.HERDR_BIN_PATH || 'herdr')
    return {
      options,
      records: createSessionRecords(options.stateDir),
      cli: createHerdrCli(program, options.session, exec)
    }
  }

  async function look(record: SessionRecord): Promise<{ state: SessionState; agent?: AgentRow }> {
    if (record.closed) {
      return { state: 'dead' }
    }
    try {
      const { cli } = setup()
      const agents = await cli.agents()
      const agent = agents.find((entry) => entry.name === record.paneKey)
      if (agent) {
        // Pane ids can be reissued; the name is what identifies the agent.
        record.terminalHandle = agent.pane_id
        return { state: 'live', agent }
      }
      const pane = (await cli.panes()).find(
        (entry) =>
          entry.pane_id === record.terminalHandle && entry.workspace_id === record.worktreeId
      )
      // Dead only when our pane is still there and holds no agent; a missing pane proves nothing.
      const vacated = pane && !agents.some((entry) => entry.pane_id === pane.pane_id)
      return { state: vacated ? 'dead' : 'cannot-tell' }
    } catch {
      return { state: 'cannot-tell' }
    }
  }

  const probe = async (record: SessionRecord) => (await look(record)).state

  /** Call only after a probe said `live` or `dead`, which proves the pane is still ours. */
  async function close(record: SessionRecord): Promise<void> {
    const { cli, records } = setup()
    if (!record.closed && record.terminalHandle) {
      await cli.closePane(record.terminalHandle)
      record.closed = true
      await records.write(record)
    }
  }

  const stopLeftovers = (record: SessionRecord | null) =>
    stopSessionLeftovers(record, { exec, records: setup().records, probe })

  /** Refuses unless any earlier agent of this ticket is finished or proven gone. */
  async function releaseEarlier(ticketId: string): Promise<SessionRecord | null> {
    let reusable: SessionRecord | null = null
    for (const record of await setup().records.all()) {
      if (record.ticketId !== ticketId || record.cleaned) {
        continue
      }
      const state = await probe(record)
      if (state !== 'dead' && !record.result) {
        throw new EngineError('invalid', `an earlier agent for this ticket is ${state}`)
      }
      if (state !== 'cannot-tell') {
        await close(record)
      }
      reusable = record
    }
    return reusable
  }

  async function launch(request: RunRequest): Promise<SessionRecord> {
    const { ticket, project } = request
    const { cli, options } = setup()
    const location = project.repo ?? project.folder
    if (!location) {
      throw new EngineError('invalid', 'the project has no repository or folder')
    }
    const earlier = await releaseEarlier(ticket.id)
    let path = location
    let branch: string | null = null
    if (project.repo) {
      branch = earlier?.branch ?? ticketBranch(ticket)
      const worktree = await ticketWorktree(exec, {
        repo: location,
        directory: join(options.stateDir, 'worktrees'),
        slug: ticketSlug(ticket),
        branch,
        remote: options.remote,
        baseBranch: options.baseBranch
      })
      path = worktree.path
      // A lost record leaves no other way to know whether an agent is still in there.
      if (worktree.existed && !earlier) {
        for (const agent of await cli.agents()) {
          const cwd = agent.foreground_cwd ?? agent.cwd
          if (!cwd || (await isInside(path, cwd))) {
            throw new EngineError('invalid', 'the ticket worktree may still have a running agent')
          }
        }
      }
    }
    const prompt = await preparedPrompt(exec, request, { path })
    await writeDefinitions(path, await context.definitions.enabled())

    const id = sessionId(request)
    const name = agentName(id)
    const made = await cli.createWorkspace(path, `quibo-${ticketSlug(ticket)}`)
    const paneId = made.root_pane.pane_id
    try {
      await cli.startAgent(name, options.agent, paneId)
      await cli.prompt(name, prompt)
    } catch (error) {
      // An agent left without its prompt would sit there as if it had finished.
      await cli.closePane(paneId)
      throw error
    }
    return {
      id,
      ticketId: ticket.id,
      run: { claimNumber: request.claimNumber, step: request.step.name },
      kind: project.repo ? 'repo' : 'folder',
      workspacePath: path,
      worktreeId: made.workspace.workspace_id,
      branch,
      terminalHandle: paneId,
      paneKey: name
    }
  }

  async function finish(record: SessionRecord): Promise<RunOutcome> {
    const request = claimChecks.get(record.id)
    const { summary } = await reportOf(record)
    const done: RunOutcome = { kind: 'done', cost: 0, summary }
    if (record.kind === 'folder' || !record.branch) {
      return done
    }
    if (!request || !(await request.holdsClaim())) {
      return unconfirmedRun(summary, 0)
    }
    return deliverRun(exec, {
      workspacePath: record.workspacePath,
      branch: record.branch,
      options: setup().options,
      ticket: request.ticket,
      summary,
      cost: 0
    })
  }

  /** Null while the run is still going, or while nothing can be proven. */
  async function settle(record: SessionRecord): Promise<RunOutcome | null> {
    const { state, agent } = await look(record)
    if (agent) {
      await rememberAgentSession(setup().records, record, agent)
    }
    // Herdr reports `done` until someone views the pane, and `idle` from then on.
    if (agent?.agent_status === 'done' || agent?.agent_status === 'idle') {
      return finish(record)
    }
    if (agent?.agent_status === 'blocked') {
      const { summary, pending } = await reportOf(record)
      const waiting = { lastAssistantMessage: summary, ...pending }
      return (await mayStillClear(setup(), record, waiting)) ? null : waitingRun(waiting)
    }
    if (agent) {
      await endPermissionWait(setup(), record)
    }
    if (state !== 'dead') {
      return null
    }
    const { summary } = await reportOf(record)
    return {
      kind: 'crash',
      cost: 0,
      reason: 'the agent exited before finishing',
      message: summary || undefined
    }
  }

  /** Concurrent callers share one settle so the branch is pushed once. */
  function settleOnce(record: SessionRecord): Promise<RunOutcome | null> {
    const running = settling.get(record.id)
    if (running) {
      return running
    }
    const { records, options } = setup()
    const attempt = settle(record)
      .then((result) => result && keepResult(records, record, result, 'herdr', options.agent))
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
      const record = await setup().records.read(sessionId(request))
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
        const result = record.result ?? (await settleOnce(record))
        if (result) {
          return result
        }
        await delay(options.pollMs)
      }
    },

    usage: async (session) =>
      runUsageOf(await setup().records.read(session.id), 'herdr', setup().options.agent),

    async state(session) {
      const record = await setup().records.read(session.id)
      return record ? probe(record) : 'cannot-tell'
    },

    async inspect(session) {
      const record = await setup().records.read(session.id)
      // Herdr reports no activity time.
      return {
        workspace: record ? await workspaceOf(record.workspacePath) : 'unknown',
        lastProgressAt: null
      }
    },

    async tail(session) {
      const { cli, records } = setup()
      const record = await records.read(session.id)
      // A pane id can be reissued, so read it only once a probe proves the pane is still ours.
      if (!record || record.closed || (await probe(record)) === 'cannot-tell') {
        return null
      }
      return record.terminalHandle
        ? cli.readPane(record.terminalHandle, TAIL_LINES).catch(() => null)
        : null
    },

    async sessions() {
      const records = await setup().records.all()
      return records.filter((record) => !record.cleaned).map(toSession)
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
      const { state, agent } = await look(record)
      if (agent) {
        await rememberAgentSession(records, record, agent)
      }
      if (state === 'cannot-tell') {
        throw new EngineError('offline', 'cannot confirm the agent stopped')
      }
      await close(record)
      const stopped: RunOutcome = { kind: 'crash', cost: 0, reason: 'stopped' }
      await keepResult(records, record, stopped, 'herdr', options.agent)
      await stopLeftovers(record)
    },

    async cleanup(session) {
      return cleanupSession(session, { ...setup(), exec, probe, close })
    }
  }
}
