import { afterEach, expect, it, vi } from 'vitest'
import { activeProviderContext } from '../../../../../shared/agent-session/conversation-context/agent-session-provider-context'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { RemoteOwnedPeerRun } from '../../../../../shared/orchestration/remote-owned-wire'
import { OPENCODE_ACP_DIALECT } from '../../../../acp/acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../../../../acp/journal/acp-structured-lane'
import { deferred } from '../../../../acp/process/testing/acp-scripted-agent.test-support'
import { providerTimelineSink } from '../../../../native-chat/agent-session-timeline/provider-timeline-plan'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { AgentSessionPreDispatchError } from '../../../../native-chat/agent-session-wire/operations/structured-agent-session-operation-settlement'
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
import { importRemoteOwnedItem } from '../../db/remote-owned/remote-owned-import'
import { recordRemoteStart, reserveRemotePlacement } from '../../db/remote-owned/remote-placements'
import { openRemoteRunLink, remoteServerPin } from '../../db/remote-owned/remote-run-links'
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
import { observeChatWorkerWorking } from './chat-worker-turn-stops'
import { reportUsageLimitContinueEnded } from './chat-worker-usage-limit-outcome'
import {
  ChatWorkerUsageLimitStalls,
  USAGE_LIMIT_STALL_MARGIN_MS,
  USAGE_LIMIT_STALL_STARTUP_DEFER_MS,
  USAGE_LIMIT_UNKNOWN_RESET_STALL_MS
} from './chat-worker-usage-limit-stall'

const SESSION = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
const HANDLE = mintStructuredWorkerHandle()
const RUNTIME = 'runtime-under-test'
let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined

afterEach(async () => {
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
  pending = false,
  peerRun
}: {
  unavailableErrorRead?: boolean
  autoContinue?: { enabled: boolean }
  pending?: boolean
  peerRun?: RemoteOwnedPeerRun
} = {}) {
  const database = new OrchestrationDb(':memory:')
  db = database
  const runId = peerRun
    ? database.admitPeerRun({ peerFingerprint: 'fp_home', peerRun }).run_id
    : database.createRun({
        objective: 'collect a report',
        coordinatorHandle: 'term_coordinator',
        coordinatorPaneKey: 'tab_coordinator:11111111-1111-4111-8111-111111111111'
      }).id
  const task = database.createTask({ spec: 'inspect a file', runId })
  const { dispatch } = database.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 10,
    taskId: task.id,
    startOptions: {}
  })
  database.prepareStartingWorkerAuthority({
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
  if (!pending) {
    database.markWorkerDispatchReady(dispatch.id)
  }

  const clock = { now: NOW }
  const wakes: string[] = []
  const timers: { run: () => unknown; at: number }[] = []
  const deps = {
    getDb: () => database,
    notify: vi.fn((_handle: string, type: string) => void wakes.push(type)),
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
  const reports: Promise<void>[] = []
  const settingsListeners = new Set<() => void>()
  const current = await createQueuedMessageTestRig({
    sessionId: SESSION,
    restartable: true,
    now: () => clock.now,
    hostDeps: {
      usageLimitAutoContinue: {
        isEnabled: () => autoContinue.enabled,
        isWorkspaceAsleep: () => false,
        subscribe: (listener) => {
          settingsListeners.add(listener)
          return () => void settingsListeners.delete(listener)
        }
      },
      onUsageLimitContinueEnded: (outcome) => reportUsageLimitContinueEnded(outcome, deps),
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
    usageLimit: { resetsAt?: number } = { resetsAt: NOW + 60_000 }
  ) => {
    timeline.apply([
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
      rows: database.listWorkerTerminalResources({ dispatchIds: [dispatch.id], limit: 1 }),
      attentionFacts: database.getWorkerAttentionFactsForDispatches([dispatch.id], NOW),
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
    return database
      .getRunMailboxHistory(runId, 20, ['escalation', 'status'])
      .toReversed()
      .map(({ payload }) => JSON.parse(payload ?? 'null'))
  }
  const setAutoContinue = (enabled: boolean) => {
    autoContinue.enabled = enabled
    settingsListeners.forEach((listener) => listener())
  }
  const prepareCancelContinue = async () => {
    const cut = await journal.reads.usageLimitCut()
    if (!cut?.resetsAt) {
      throw new Error('expected a scheduled continue')
    }
    const { turnItemId, resetsAt } = cut
    return () =>
      current.host.usageLimitContinue.cancel({ sessionId: SESSION, turnItemId, resetsAt })
  }
  const tickAt = async (at: number) => {
    clock.now = at
    await current.host.usageLimitContinue.tick()
  }
  const resume = async () => {
    const followUp = current.send('Continue the same task', undefined, {
      fence: record().lease.runtimeFence,
      internal: true
    })
    expect(await followUp.result).toMatchObject({ ok: true })
    await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    const resumed = sessions.get(SESSION)?.child
    if (!resumed?.generation) {
      throw new Error('expected the resumed provider')
    }
    expect(resumed.fence).not.toBe(child.fence)
    return { fence: resumed.fence, acquisitionGeneration: resumed.generation }
  }
  return {
    deps,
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
    wakes,
    unread: () => database.getUnreadRunMailbox(runId),
    setAutoContinue,
    prepareCancelContinue,
    tickAt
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
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.task_id).toBe(worker.task.id)
  expect(activeProviderContext(worker.record()).head?.handle.nativeId).toBe(linkedThread)
  worker.database.completeDispatch(worker.dispatch.id)
  await worker.current.host.handleAdapterEvent({ ...worker.exit, ...resumed })
  expect(await worker.readReports()).toHaveLength(1)
})

it('keeps inspection guidance when an idle provider exits behind a usage-limit mail hold', async () => {
  const worker = await startWorker()
  await worker.finishAtUsageLimit()
  expect(await worker.journal.queuedMessages.failureHolds()).toBe(true)
  await worker.reportExit()
  expect(worker.project()).toMatchObject({
    liveness: { verdict: 'exited' },
    nextAction: { argv: ['orchestration', 'worker-read', '--dispatch', worker.dispatch.id] }
  })
})

it('wakes on a proven exit when the journal detail read fails and leaves an explicit stop quiet', async () => {
  const worker = await startWorker({ unavailableErrorRead: true })
  const writeStarted = deferred<void>()
  const releaseWrite = deferred<void>()
  const appendSteps = worker.journal.appendSteps.bind(worker.journal)
  const slowWrite = vi
    .spyOn(worker.journal, 'appendSteps')
    .mockImplementationOnce(async (...args) => {
      writeStarted.resolve(undefined)
      await releaseWrite.promise
      return appendSteps(...args)
    })
  try {
    worker.writePartialReply()
    const written = worker.sink.written?.()
    await writeStarted.promise
    const ended = worker.reportExit()
    releaseWrite.resolve(undefined)
    await Promise.all([written, ended])
  } finally {
    releaseWrite.resolve(undefined)
    slowWrite.mockRestore()
  }

  expect(await worker.readReports()).toMatchObject([
    { turnOutcome: 'interruption', dispatchId: worker.dispatch.id }
  ])
  await worker.resume()
  await worker.lifetime.stopAgent(SESSION, { recorded: 'user-stop' })
  expect(worker.project()).toMatchObject({
    liveness: { verdict: 'exited' },
    attention: { requiresAction: false },
    nextAction: { argv: ['orchestration', 'worker-read', '--dispatch', worker.dispatch.id] }
  })
  expect(await worker.readReports()).toHaveLength(1)
})

it('leaves a task note without a wake while Orca can continue, and wakes for a limit with auto-continue off', async () => {
  const autoContinue = { enabled: true }
  const worker = await startWorker({ autoContinue })
  const resetsAt = new Date(NOW + 60_000).toISOString()
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toMatchObject([
    { failureKind: 'usageLimitReached', resetsAt, continuesAt: resetsAt, orcaContinues: true }
  ])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.progress_note).toContain(
    `Orca is scheduled to continue this worker at ${resetsAt}`
  )
  expect(worker.unread()).toEqual([])
  expect(worker.wakes).toEqual([])

  // The continued turn meets the same limit while Orca still continues it: no second escalation.
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('continued')
  expect(await worker.readReports()).toHaveLength(2)
  expect(worker.wakes).toEqual([])

  // Orca no longer continues it: the next limit escalates once more, with the reset.
  autoContinue.enabled = false
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('stopped')
  const reports = await worker.readReports()
  expect(reports).toHaveLength(3)
  expect(reports[2]).toMatchObject({ failureKind: 'usageLimitReached', resetsAt })
  expect(reports[2]).not.toHaveProperty('orcaContinues')
  expect(worker.wakes).toEqual(['escalation'])
})

it('wakes a paired worker’s home coordinator once for a scheduled usage limit', async () => {
  const home = new OrchestrationDb(':memory:')
  try {
    const { id: homeRunId } = home.createRun({
      objective: 'collect a report',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const server = {
      environmentId: 'env_worker',
      name: 'Worker host',
      peerFingerprint: 'fp_worker',
      homePeerFingerprint: 'fp_home',
      pairingRevision: 1
    }
    const link = openRemoteRunLink(home, homeRunId, server)
    const conversationId = link.conversation_id
    const worker = await startWorker({
      autoContinue: { enabled: true },
      peerRun: { runId: homeRunId, conversationId, label: 'Home' }
    })
    reserveRemotePlacement(home, {
      link,
      taskId: worker.task.id,
      requestKey: 'start',
      create: { spec: worker.task.spec },
      creator: { kind: 'system' }
    })
    recordRemoteStart(home, {
      conversationId,
      taskId: worker.task.id,
      dispatchId: worker.dispatch.id,
      peerRunId: worker.dispatch.run_id,
      requestKey: 'start'
    })

    await worker.finishAtUsageLimit()
    expect(await worker.readReports()).toMatchObject([
      { failureKind: 'usageLimitReached', continuesAt: new Date(NOW + 60_000).toISOString() }
    ])
    observeChatWorkerWorking(SESSION, worker.deps)
    await worker.finishAtUsageLimit('continued')
    expect(await worker.readReports()).toHaveLength(1)
    expect(worker.database.getDispatchContextById(worker.dispatch.id)?.progress_note).toBeNull()

    const pending = worker.database.listPendingFederationRelay(conversationId, 'to_home')
    const importMail = () =>
      pending
        .map((item) =>
          importRemoteOwnedItem(home, remoteServerPin(server), {
            conversationId,
            sequence: item.sequence,
            messageId: item.message_id,
            kind: item.kind,
            payload: item.payload
          })
        )
        .filter(Boolean)
    expect(importMail()).toEqual([{ to: `run:${homeRunId}`, type: 'escalation' }])
    expect(importMail()).toEqual([])
  } finally {
    home.close()
  }
})

it('records a passive note when the first turn hits its limit before the Dispatch is ready', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true }, pending: true })
  await worker.finishAtUsageLimit()
  await worker.readReports()
  expect(worker.database.getDispatchContextById(worker.dispatch.id)).toMatchObject({
    status: 'pending',
    progress_note: `Usage limit reached. Orca is scheduled to continue this worker at ${new Date(NOW + 60_000).toISOString()}.`
  })
  expect(worker.wakes).toEqual([])
  expect(worker.unread()).toEqual([])
})

it.each(['cancelled', 'stopped', 'disabled', 'failed'] as const)(
  'wakes once when the scheduled automatic continue is %s',
  async (outcome) => {
    const worker = await startWorker({ autoContinue: { enabled: true } })
    const reset = NOW + 60_000
    await worker.finishAtUsageLimit()
    await worker.readReports()
    expect(worker.wakes).toEqual([])

    if (outcome === 'cancelled') {
      // A new host still honors the saved promise, including for a chat it has not loaded.
      const cancelContinue = await worker.prepareCancelContinue()
      await worker.current.restartHostProcess()
      setStructuredAgentSessionHost(worker.current.host)
      worker.restart()
      expect(worker.wakes).toEqual([])
      await cancelContinue()
      await cancelContinue()
    } else if (outcome === 'stopped') {
      expect(await worker.current.stop()).toMatchObject({ ok: true })
    } else if (outcome === 'disabled') {
      worker.setAutoContinue(false)
      worker.setAutoContinue(false)
    } else {
      vi.spyOn(worker.current.host, 'send').mockRejectedValue(
        new AgentSessionPreDispatchError('admission failed')
      )
      for (const offset of [1, 2, 4, 8, 16]) {
        await worker.tickAt(reset + offset * 60_000)
      }
    }
    expect(worker.wakes).toEqual(['escalation'])
    expect(worker.unread()).toHaveLength(1)
    await worker.advanceTo(reset + 2 * 60 * 60_000)
    expect(worker.wakes).toEqual(['escalation'])
  }
)

it('owes a new wake for a scheduled limit after a prior cancellation was reported', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  await worker.readReports()
  await (
    await worker.prepareCancelContinue()
  )()
  observeChatWorkerWorking(SESSION, worker.deps)
  await worker.finishAtUsageLimit('second')
  await worker.readReports()
  expect(worker.wakes).toEqual(['escalation'])
  await (
    await worker.prepareCancelContinue()
  )()
  expect(worker.wakes).toEqual(['escalation', 'escalation'])
})

it('keeps an admitted continue quiet when the setting turns off before its working status arrives', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  await worker.readReports()
  const admitted = deferred<void>()
  const returnResult = deferred<void>()
  const send = worker.current.host.send
  vi.spyOn(worker.current.host, 'send').mockImplementationOnce(async (...args) => {
    const result = await send(...args)
    admitted.resolve()
    await returnResult.promise
    return result
  })
  const tick = worker.tickAt(NOW + 80_000)
  await admitted.promise
  worker.setAutoContinue(false)
  returnResult.resolve()
  await tick
  expect(worker.wakes).toEqual([])
})

it('uses a later cut’s own deadline and wakes once if its continue never arrives', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  observeChatWorkerWorking(SESSION, worker.deps)
  const later = NOW + 3 * 60 * 60_000
  await worker.finishAtUsageLimit('continued', { resetsAt: later })
  expect(await worker.readReports()).toHaveLength(2)
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.progress_note).toContain(
    new Date(later).toISOString()
  )
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS)
  expect(worker.wakes).toEqual([])
  await worker.advanceTo(later + USAGE_LIMIT_STALL_MARGIN_MS - 1)
  expect(worker.wakes).toEqual([])
  await worker.advanceTo(later + USAGE_LIMIT_STALL_MARGIN_MS)
  const last = await worker.readReports()
  expect(last).toHaveLength(3)
  expect(last[2]).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(last[2]).toHaveProperty('stalledSince')
  expect(last[2]).not.toHaveProperty('continuesAt')

  // A restart sends nothing more.
  worker.restart()
  await worker.advanceTo(later + 2 * 60 * 60_000)
  expect(worker.wakes).toEqual(['escalation'])
})

it('sends no stall wake when the worker resumes before the deadline, and keeps no timer for it', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  expect(worker.armedStalls()).toBe(1)
  observeChatWorkerWorking(SESSION, worker.deps)
  expect(worker.armedStalls()).toBe(0)
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS + 60 * 60_000)
  worker.restart()
  expect(await worker.readReports()).toHaveLength(1)
})

it.each(['exit', 'close'] as const)(
  'wakes through the existing deadline when the replacement %s report cannot be stored',
  async (event) => {
    const worker = await startWorker({ autoContinue: { enabled: true } })
    await worker.finishAtUsageLimit()
    expect(await worker.readReports()).toHaveLength(1)
    const { notify } = worker.deps
    notify.mockClear()
    vi.spyOn(worker.database, 'insertMessage').mockImplementationOnce(() => {
      throw new Error('transient insert error')
    })
    const closed = { sessionId: SESSION, fence: worker.exit.fence }
    if (event === 'exit') {
      reportChatWorkerProviderDeath({ ...closed, reason: null }, worker.deps)
    } else {
      reportChatWorkerClosedByUser(closed, RUNTIME, worker.deps)
    }
    const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
    expect(await worker.readReports()).toHaveLength(1)
    expect(notify).not.toHaveBeenCalled()
    await worker.advanceTo(due)
    const reports = await worker.readReports()
    expect(reports).toHaveLength(2)
    expect(reports[1]).toHaveProperty('stalledSince')
    expect(notify).toHaveBeenCalledTimes(1)
    expect(worker.armedStalls()).toBe(0)
  }
)

it('re-arms a stall deadline the restart found still pending, and wakes once when it passes', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  // The app went down before the deadline; the restarted app arms it from its records.
  worker.restart()
  await worker.advanceTo(NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing the reminder when storing it fails, and sends it once storage recovers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const insert = worker.database.insertMessage.bind(worker.database)
  let failures = 1
  worker.database.insertMessage = (message) => {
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

it('keeps owing the reminder when reading its records fails as it comes due', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const read = worker.database.getMessageById.bind(worker.database)
  let failures = 1
  worker.database.getMessageById = (id) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database is locked')
    }
    return read(id)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  await worker.advanceTo(due)
  expect(await worker.readReports()).toHaveLength(1)
  await worker.advanceTo(due + 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing a reminder whose records could not be read when it was armed', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const read = worker.database.getMessageById.bind(worker.database)
  let failures = 1
  worker.database.getMessageById = (id) => {
    if (failures > 0) {
      failures -= 1
      throw new Error('database is locked')
    }
    return read(id)
  }
  worker.restart()
  await worker.advanceTo(NOW + 60 * 60_000)
  await worker.advanceTo(NOW + 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps owing reminders when a restart could not list the held workers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  worker.restart({ listed: false })
  await worker.advanceTo(NOW + 60 * 60_000)
  await worker.advanceTo(NOW + 60 * 60_000)
  expect(await worker.readReports()).toHaveLength(2)
})

it('keeps one hourly probe for a reminder whose saves gave up, and delivers it once storage recovers', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  const insert = worker.database.insertMessage.bind(worker.database)
  let full = true
  worker.database.insertMessage = (message) => {
    if (full) {
      throw new Error('database or disk is full')
    }
    return insert(message)
  }
  const due = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS
  const minute = 60_000
  // The first try and six retries, backing off: then only the shared probe is left.
  for (const offset of [0, 1, 3, 7, 15, 31, 63]) {
    await worker.advanceTo(due + offset * minute)
  }
  expect(worker.armedStalls()).toBe(0)
  expect(worker.pendingTimers()).toBe(1)
  // A probe that fails again rejoins the set: still one timer, no new retry series.
  await worker.advanceTo(due + 123 * minute)
  await worker.advanceTo(due + 123 * minute)
  expect(worker.pendingTimers()).toBe(1)
  expect(await worker.readReports()).toHaveLength(1)
  full = false
  await worker.advanceTo(due + 183 * minute)
  await worker.advanceTo(due + 183 * minute)
  expect(await worker.readReports()).toHaveLength(2)
  expect(worker.pendingTimers()).toBe(0)
})

it('holds a deadline that passed while Orca was down until its continue sweep had its chance', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit()
  expect(await worker.readReports()).toHaveLength(1)
  worker.quit()
  const back = NOW + 60_000 + USAGE_LIMIT_STALL_MARGIN_MS + 60 * 60_000
  await worker.advanceTo(back)
  worker.restart()
  // Orca still has this continue due: the reminder waits for the sweep, then a bounded while more.
  for (let at = back; at < back + USAGE_LIMIT_STALL_STARTUP_DEFER_MS; at += 30_000) {
    await worker.advanceTo(at)
  }
  expect(await worker.readReports()).toHaveLength(1)
  for (
    let at = back + USAGE_LIMIT_STALL_STARTUP_DEFER_MS;
    at <= back + 2 * USAGE_LIMIT_STALL_STARTUP_DEFER_MS;
    at += 30_000
  ) {
    await worker.advanceTo(at)
  }
  expect(await worker.readReports()).toHaveLength(2)
})

it('owes no stall wake for a usage limit with no reset time: its one escalation already says to act', async () => {
  const worker = await startWorker({ autoContinue: { enabled: true } })
  await worker.finishAtUsageLimit('work', {})
  const [first] = await worker.readReports()
  expect(first).toMatchObject({ failureKind: 'usageLimitReached' })
  expect(first).not.toHaveProperty('orcaContinues')
  worker.restart()
  await worker.advanceTo(NOW + 2 * USAGE_LIMIT_UNKNOWN_RESET_STALL_MS)
  expect(await worker.readReports()).toHaveLength(1)
})

it('fails the Dispatch and tells the coordinator once when a person closes a running chat worker', async () => {
  const worker = await startWorker()
  await worker.current.host.close(SESSION, 'user-close')
  await worker.current.host.close(SESSION, 'user-close')

  expect(await worker.readReports()).toMatchObject([
    { dispatchId: worker.dispatch.id, handle: HANDLE, stopReason: 'lost' }
  ])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('failed')
  expect(worker.database.getWorkerDispatch(worker.dispatch.id)?.state).toBe('failed')
})

/** The provider outlives this stop, which keeps its cause on the still-live child. */
async function leaveStopUnproven(
  worker: Awaited<ReturnType<typeof startWorker>>,
  stop: () => Promise<void>
) {
  worker.current.closeSession.mockResolvedValueOnce(false)
  await expect(stop()).rejects.toThrow()
  expect(worker.current.host.collaboratorsForTests().sessions.get(SESSION)?.child).toBeTruthy()
}

it.each([
  [
    'an Orca eviction',
    (worker: Awaited<ReturnType<typeof startWorker>>) => worker.current.host.close(SESSION, 'evict')
  ],
  [
    'an Orca eviction that joins a workspace sleep stop',
    async (worker: Awaited<ReturnType<typeof startWorker>>) => {
      // Sleep's stop is left unproven, so the eviction joins its 'user-close' on the live provider.
      await leaveStopUnproven(worker, () =>
        worker.lifetime.stopAgent(SESSION, { cause: 'user-close' })
      )
      await worker.current.host.close(SESSION, 'evict')
    }
  ],
  [
    "a person's close that joins an unproven Stop",
    async (worker: Awaited<ReturnType<typeof startWorker>>) => {
      await leaveStopUnproven(worker, () =>
        worker.lifetime.stopAgent(SESSION, { recorded: 'user-stop' })
      )
      await worker.current.host.close(SESSION, 'user-close')
    }
  ],
  [
    "a person's close after workspace sleep already stopped the provider",
    async (worker: Awaited<ReturnType<typeof startWorker>>) => {
      await worker.lifetime.stopAgent(SESSION, { cause: 'user-close' })
      await worker.current.host.close(SESSION, 'user-close')
    }
  ],
  [
    'quitting Orca',
    (worker: Awaited<ReturnType<typeof startWorker>>) =>
      worker.current.host.flushAllStreamedEvents({ trigger: 'quit' })
  ]
])('sends no closed-worker message for %s', async (_, end) => {
  const worker = await startWorker()
  await end(worker)
  expect(await worker.readReports()).toEqual([])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('dispatched')
})

it('sends nothing when a person closes a chat worker that already reported worker_done', async () => {
  const worker = await startWorker()
  worker.database.completeDispatch(worker.dispatch.id)
  await worker.current.host.close(SESSION, 'user-close')
  expect(await worker.readReports()).toEqual([])
  expect(worker.database.getDispatchContextById(worker.dispatch.id)?.status).toBe('completed')
})

it('leaves an in-flight worker-stop to settle its own stop when a person closes the chat', async () => {
  const worker = await startWorker()
  worker.database.beginWorkerStop(worker.dispatch.id, RUNTIME)
  await worker.current.host.close(SESSION, 'user-close')
  expect(await worker.readReports()).toEqual([])
  expect(worker.database.getWorkerDispatch(worker.dispatch.id)?.state).toBe('stopping')
})
