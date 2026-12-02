import { expect, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../shared/agent-session/failures/agent-session-failure-words'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { RemoteOwnedPeerRun } from '../../../../../shared/orchestration/remote-owned-wire'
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
import { OrchestrationDb } from '../../db/orchestration-db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../terminal-authority/structured-sessions/structured-worker-identity'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from './chat-worker-provider-death'
import { reportUsageLimitContinueEnded } from './chat-worker-usage-limit-outcome'
import { ChatWorkerUsageLimitStalls } from './chat-worker-usage-limit-stall'

export const SESSION = testOrcaSessionId('7e3b9d15-2c4a-4f86-a0b1-5c9e2d7f3b64')
export const HANDLE = mintStructuredWorkerHandle()
export const RUNTIME = 'runtime-under-test'
let db: OrchestrationDb | undefined
let rig: QueuedMessageTestRig | undefined
let lane: AcpStructuredLane | undefined

export async function disposeWorker(): Promise<void> {
  lane?.dispose()
  structuredWorkerIdentities.forget(HANDLE)
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  db?.close()
  lane = undefined
  rig = undefined
  db = undefined
}

export async function startWorker({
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
  return {
    deps,
    current,
    database,
    task,
    dispatch,
    journal,
    sink,
    record,
    endTimeline,
    finishAtUsageLimit,
    writePartialReply,
    readReports,
    reportExit,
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
