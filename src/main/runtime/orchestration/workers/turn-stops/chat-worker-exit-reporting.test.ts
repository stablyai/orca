import { afterEach, expect, it, vi } from 'vitest'
import { activeProviderContext } from '#shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '#shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { recordingStructuredAgentSessionLogger } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW as NOW
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { projectWorkerFleet } from '../../../rpc/methods/orchestration/worker/fleet/worker-list-projection'
import { OrchestrationDb } from '../../db/orchestration-db'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { MailPointerRepointScheduler } from '../../mailbox/notifications/mail-pointer-repoint-scheduler'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { createSessionWorkerLivenessReader } from '../lifecycle/session-worker-liveness'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from './chat-worker-provider-death'
import {
  ChatWorkerUsageLimitStalls,
  USAGE_LIMIT_STALL_MARGIN_MS
} from './chat-worker-usage-limit-stall'

const SESSION = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
const HANDLE = mintStructuredWorkerHandle()
const RUNTIME = 'runtime-under-test'
let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined

afterEach(async () => {
  vi.useRealTimers()
  lane?.dispose()
  structuredWorkerIdentities.forget(HANDLE)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  lane = undefined
  rig = undefined
  db = undefined
})

async function startWorker({
  unavailableErrorRead = false,
  autoContinue = { enabled: false },
  accountKey = () => 'fixture-payer'
} = {}) {
  const database = new OrchestrationDb(':memory:')
  db = database
  const run = database.runs.createRun({
    objective: 'collect a report',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
  })
  const task = database.tasks.createTask({ spec: 'inspect a file', runId: run.id })
  const { dispatch } = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  database.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: HANDLE,
    paneKey: mintStructuredWorkerPaneKey(SESSION),
    processIncarnation: structuredWorkerProcessIncarnation(SESSION),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: HOST_TEST_LOCATION.workspaceId,
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  database.workerDispatches.markWorkerDispatchReady(dispatch.id)

  const clock = { now: NOW }
  const timers: { run: () => unknown; at: number }[] = []
  const goneReports = new MailPointerRepointScheduler(() => {})
  const deps = {
    getDb: () => database,
    notify: vi.fn(),
    retryGoneReport: (dispatchId: string, retry: () => Promise<boolean>) =>
      goneReports.retryGoneReport(dispatchId, retry),
    isWaitingForMail: () => false,
    usageLimitStall: {
      arm: (dispatchId: string) => stalls.arm(dispatchId),
      reported: (dispatchId: string, facts: Record<string, unknown> | undefined) =>
        stalls.reported(dispatchId, facts),
      release: (dispatchId: string) => stalls.release(dispatchId),
      retire: (dispatchId: string | null) => stalls.retire(dispatchId),
      rescanLater: () => stalls.rescanLater(),
      dispose: () => stalls.dispose()
    }
  }
  // A new instance is a restart: no timer outlives it.
  const startStalls = () =>
    new ChatWorkerUsageLimitStalls({
      ...deps,
      now: () => clock.now,
      startedAt: clock.now,
      setTimer: (run, delayMs) => {
        const timer = { run, at: clock.now + delayMs }
        timers.push(timer)
        return { cancel: () => void timers.splice(timers.indexOf(timer), 1) }
      }
    })
  let stalls = startStalls()
  const advanceTo = async (at: number) => {
    clock.now = at
    for (const timer of timers.filter((t) => t.at <= at)) {
      timers.splice(timers.indexOf(timer), 1)
      await timer.run()
    }
  }
  /** Orca quits: its timers go with it. */
  const quit = () => {
    timers.length = 0
  }
  /** `listed: false`: the restart could not list its open Dispatches. */
  const restart = ({ listed = true } = {}) => {
    quit()
    stalls = startStalls()
    if (listed) {
      stalls.arm(dispatch.id)
    } else {
      stalls.rescanLater()
    }
  }
  const armedStalls = () => stalls.size
  const pendingTimers = () => timers.length
  const mailWorker = (body: string) =>
    database.messages.insertMessage({
      from: 'term_coordinator',
      to: `dispatch:${dispatch.id}`,
      subject: 'More work',
      body,
      type: 'status',
      runId: run.id
    })
  const reports: Promise<void>[] = []
  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    accountKey,
    hostDeps: {
      usageLimitAutoContinue: {
        isEnabled: () => autoContinue.enabled,
        isWorkspaceAsleep: () => false,
        subscribe: () => () => {}
      },
      onRequestFailure: (failure) => {
        const request = unavailableErrorRead
          ? { ...failure, read: () => Promise.reject(new Error('journal read unavailable')) }
          : failure
        reports.push(escalateChatWorkerError(request, deps))
      },
      onIdleProviderDeath: (death) => reportChatWorkerProviderDeath(death, deps),
      onUserClosedProvider: (closed) => reportChatWorkerClosedByUser(closed, RUNTIME, deps)
    }
  })
  rig = current
  setStructuredAgentSessionHost(current.host)
  await current.store.setSessionTabVisibility(SESSION, true)
  const { sessions, lifetime } = current.host.collaboratorsForTests()
  await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
  const journal = sessions.get(SESSION)?.journal
  const child = sessions.get(SESSION)?.child
  const sink = providerTimelineSink(current.providerEvents())
  if (!journal || !child?.generation || !sink) {
    throw new Error('expected the attached provider')
  }

  const timeline = new AcpStructuredLane({
    sink,
    sessionId: SESSION,
    agent: 'codex',
    agentName: 'Worker',
    generation: child.generation,
    providerSessionId: 'fixture-thread',
    dialect: OPENCODE_ACP_DIALECT,
    logger: recordingStructuredAgentSessionLogger().logger,
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  lane = timeline
  timeline.apply([{ type: 'turn.open', turn: 'work', at: NOW - 100 }])
  await sink.written?.()

  const exit = {
    type: 'ended',
    sessionId: SESSION,
    cause: 'unexpected-exit',
    reason: 'provider process exited',
    failure: agentSessionFailureFact('providerExited', {
      detail: { text: 'fixture process exit code 42', audience: 'log' }
    }),
    fence: child.fence,
    acquisitionGeneration: child.generation,
    observedAt: NOW
  } as const
  const reportExit = () => current.host.handleAdapterEvent(exit)
  const endTimeline = () =>
    timeline.apply([{ type: 'session.ended', verdict: { state: 'interrupted', completedAt: NOW } }])
  const finishAtUsageLimit = async (
    turn = 'work',
    usageLimit: { resetsAt?: number } = { resetsAt: NOW + 60_000 },
    clientMessageId?: string
  ) => {
    timeline.apply([
      ...(clientMessageId
        ? [{ type: 'input.accepted' as const, clientMessageId, requestedAt: NOW, join: { turn } }]
        : []),
      ...(turn === 'work' ? [] : [{ type: 'turn.open' as const, turn, at: NOW }]),
      {
        type: 'item.open',
        item: `usage-limit-${turn}`,
        join: { turn },
        body: {
          kind: 'status',
          ...agentSessionFailureWords(
            agentSessionFailureFact('usageLimitReached', { usageLimit }),
            { surface: 'row' }
          )
        }
      },
      {
        type: 'turn.end',
        turn,
        state: 'completed',
        outcome: 'failure',
        at: turn === 'work' ? NOW - 1 : NOW + 1
      }
    ])
    await sink.written?.()
  }
  const writePartialReply = () => {
    timeline.apply([
      { type: 'text.delta', item: { id: 'reply' }, channel: 'assistant', text: 'Work in progress' }
    ])
    timeline.flush()
  }
  const record = () => current.store.requireWritableRecord(SESSION)
  const project = () =>
    projectWorkerFleet({
      rows: database.terminalListing.listWorkerTerminalResources({
        dispatchIds: [dispatch.id],
        limit: 1
      }),
      attentionFacts: database.terminalListing.getWorkerAttentionFactsForDispatches(
        [dispatch.id],
        NOW
      ),
      statuses: [],
      observeSession: createSessionWorkerLivenessReader(database, [], undefined, {
        includeResumeGuidance: true
      }),
      limit: 1,
      now: NOW
    }).workers[0]
  const readReports = async () => {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await Promise.all(reports)
    return database.runDeliveries
      .getUnreadRunMailbox(run.id, 20, ['escalation'])
      .map(({ payload }) => JSON.parse(payload ?? 'null'))
  }
  const resume = async () => {
    const followUp = current.send('Continue the same task', undefined, {
      fence: record().lease.runtimeFence,
      internal: true
    })
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    // A ready provider has not yet been handed the follow-up; a Stop before that leaves it queued to start the agent again.
    await eventually(async () =>
      expect((await current.submission(followUp.id))?.handedOverAt).toBeDefined()
    )
    const resumed = sessions.get(SESSION)?.child
    if (!resumed?.generation) {
      throw new Error('expected the resumed provider')
    }
    expect(resumed.fence).not.toBe(child.fence)
    return { fence: resumed.fence, acquisitionGeneration: resumed.generation }
  }
  return {
    deps,
    goneReports,
    current,
    database,
    task,
    dispatch,
    journal,
    sink,
    record,
    project,
    endTimeline,
    finishAtUsageLimit,
    writePartialReply,
    readReports,
    reportExit,
    resume,
    lifetime,
    exit,
    advanceTo,
    quit,
    restart,
    armedStalls,
    pendingTimers,
    mailWorker
  }
}

it('reports the same interrupted request once and offers in-place resume after the adapter settles it first', async () => {
  const worker = await startWorker()
  const linkedThread = activeProviderContext(worker.record()).head?.handle.nativeId
  worker.endTimeline()
  await worker.sink.written?.()
  await worker.reportExit()
  await worker.reportExit()

  expect(await worker.readReports()).toMatchObject([
    {
      turnOutcome: 'interruption',
      dispatchId: worker.dispatch.id,
      failureKind: 'providerExited',
      detail: 'fixture process exit code 42'
    }
  ])
  expect(worker.project()).toMatchObject({
    liveness: { verdict: 'exited' },
    stage: { worker: 'ready', dispatch: 'dispatched', detail: 'input_accepted' },
    attention: { requiresAction: true, categories: ['interruption'] },
    nextAction: {
      kind: 'recover',
      argv: [
        'orchestration',
        'send',
        '--to',
        `dispatch:${worker.dispatch.id}`,
        '--subject',
        'Continue',
        '--body',
        'Continue the interrupted task.'
      ]
    }
  })

  const resumed = await worker.resume()
  expect(worker.database.dispatches.getDispatchContextById(worker.dispatch.id)?.task_id).toBe(
    worker.task.id
  )
  expect(activeProviderContext(worker.record()).head?.handle.nativeId).toBe(linkedThread)
  worker.database.dispatchCompletion.completeDispatch(worker.dispatch.id)
  await worker.current.host.handleAdapterEvent({ ...worker.exit, ...resumed })
  expect(await worker.readReports()).toHaveLength(1)
})

it('allows a Task retry when a usage-limited chat closes and its exit report rolls back', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  const { database, dispatch, deps, task } = worker
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toMatchObject([
    { failureKind: 'usageLimitReached', orcaContinues: true }
  ])
  deps.notify.mockClear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  database.db.exec(`CREATE TEMP TRIGGER fail_exit_report BEFORE INSERT ON messages
    BEGIN SELECT RAISE(ROLLBACK, 'transient exit report write failure'); END`)
  try {
    await worker.current.host.close(SESSION, 'user-close')
    await vi.advanceTimersByTimeAsync(60_000)
  } finally {
    database.db.exec('DROP TRIGGER fail_exit_report')
  }

  expect(database.dispatches.getDispatchContextById(dispatch.id)).toMatchObject({
    status: 'failed',
    termination_reason: 'operator_close'
  })
  expect(database.workerDispatches.getWorkerDispatch(dispatch.id)?.state).toBe('failed')
  expect(database.tasks.getTask(task.id)?.status).toBe('ready')
  expect(readWorkerPresence(database, dispatch.id)).toMatchObject({
    presence: 'gone',
    report: expect.any(String)
  })
  expect(deps.notify).not.toHaveBeenCalled()
  expect(worker.armedStalls()).toBe(0)
  const retry = database.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    retryOf: dispatch.id,
    startOptions: {}
  })
  expect(retry.dispatch.id).not.toBe(dispatch.id)

  await vi.advanceTimersByTimeAsync(120_000)
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS)
  expect(await worker.readReports()).toMatchObject([
    { failureKind: 'usageLimitReached' },
    { dispatchId: dispatch.id, stopReason: 'lost' }
  ])
  expect(deps.notify).toHaveBeenCalledTimes(1)
  expect(worker.goneReports.pendingCount).toBe(0)
  expect(readWorkerPresence(database, dispatch.id)).toMatchObject({
    presence: 'gone',
    report: null
  })
})

it('keeps owing the reminder when storing it fails, and sends it once storage recovers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const insert = worker.database.messages.insertMessage.bind(worker.database.messages)
  let failures = 1
  worker.database.messages.insertMessage = (message) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database or disk is full')
    }
    return insert(message)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due)
  expect(await worker.readReports()).toHaveLength(1)
  await worker.advanceTo(due + 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

// The reminder tells the coordinator to stop the worker, and both timers run out at the same wake.
it('lets Orca continue a worker first when the computer slept past its reset', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const wake = NOW + 8 * 60 * 60_000
  await worker.advanceTo(wake)
  expect(await worker.readReports()).toHaveLength(1)
  for (let minute = 1; minute <= 12; minute += 1) {
    await worker.advanceTo(wake + minute * 60_000)
  }
  expect(await worker.readReports()).toHaveLength(2)
})

it('leaves an in-flight worker-stop to settle its own stop when a person closes the chat', async () => {
  const worker = await startWorker()
  worker.database.workerStops.beginWorkerStop(worker.dispatch.id, RUNTIME)
  await worker.current.host.close(SESSION, 'user-close')
  expect(await worker.readReports()).toEqual([])
  expect(worker.database.workerDispatches.getWorkerDispatch(worker.dispatch.id)?.state).toBe(
    'stopping'
  )
})
