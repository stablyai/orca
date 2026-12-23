import { setTimeout as delay } from 'node:timers/promises'
import {
  EngineError,
  type EngineContext,
  type RunnerHost,
  type RunOutcome,
  type RunRequest,
  type SessionState
} from '../../contracts'
import type { Broker } from '../../broker'
import { BrokerWaitsError, WAITS_FOR_APP } from '../../broker/broker-waits-error'
import { stopSessionLeftovers } from '../leftover-processes'
import { keepResult } from '../session-usage'
import { askOwner, endWaits, recordCalls } from '../waiting-agent'
import { answerOf } from './agent-answer'
import { cleanupSession } from './cleanup-session'
import { deliverRun, unconfirmedRun } from './deliver-branch'
import { headCommit } from './git-workspace'
import { createOrcaCli, defaultOrcaCli, defaultQuiboUserDataPath, type Exec } from './orca-cli'
import { rememberPaneSession, type FindPaneSession } from './pane-session'
import { launchTicket } from './launch-ticket'
import { orcaRunnerOptions } from './runner-options'
import { createSessionRecords, type SessionRecord } from './session-records'
import { agentRows, inspect, probeTerminal, readTail } from './session-inspection'
import { sessionId } from './session-id'
import { agentOf, toSession } from './session-view'
import { crashedRun, interruptedRun, waitingRun } from './agent-question'
import { usageLimitOutcome } from './usage-limit-message'

export function createOrcaRunnerWith(
  context: Pick<EngineContext, 'config'> & {
    definitions: Pick<EngineContext['definitions'], 'enabled'>
    /** Filled in after this factory ran. */
    broker?: Broker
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

  /** `exec`, or while the organisation's switch is on, one that reaches GitHub through Quibo. */
  const execFor = async (
    who: string,
    { repo }: RunRequest['project'],
    branch: string | null
  ): Promise<Exec> => {
    const scope = { who, repository: repo, workspacePath: null, branch }
    return (await context.broker?.execFor(exec, scope)) ?? exec
  }

  /** Null while the work waits for Quibo to be open; the next look tries again. */
  async function finish(record: SessionRecord, summary: string): Promise<RunOutcome | null> {
    const request = claimChecks.get(record.id)
    if (record.kind === 'folder' || !record.branch) {
      return { kind: 'done', cost: 0, summary }
    }
    if (!request || !(await request.holdsClaim())) {
      return unconfirmedRun(summary, 0)
    }
    const guarded = await execFor(record.id, request.project, record.branch)
    // Kept before anything is sent: a try that is cut short may already have merged the base in.
    if (guarded !== exec && !record.finished) {
      const commit = await headCommit(exec, record.workspacePath)
      record.finished = { summary, commit }
      await setup().records.write(record)
    }
    const delivery = deliverRun(guarded, {
      workspacePath: record.workspacePath,
      branch: record.branch,
      options: setup().options,
      ticket: request.ticket,
      step: request.step,
      summary,
      cost: 0,
      ...(record.finished ? { endedAt: record.finished.commit } : {})
    })
    return delivery.catch(async (error: unknown) => {
      if (!(error instanceof BrokerWaitsError)) {
        throw error
      }
      await request.reportWaiting?.(WAITS_FOR_APP)
      return null
    })
  }

  /** Null while the run is still going, or while nothing can be proven. */
  async function settle(record: SessionRecord): Promise<RunOutcome | null> {
    if (record.finished) {
      return finish(record, record.finished.summary)
    }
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
      const record = {
        ...(await launchTicket(request, { context, exec, execFor, releaseEarlier, ...setup() })),
        startedAt
      }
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
