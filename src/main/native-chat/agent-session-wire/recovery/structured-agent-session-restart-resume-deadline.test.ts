import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { MAX_TIMER_DELAY_MS } from '../../../../shared/concurrency/timer-delay'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import { AgentSessionRecoveryCapsule } from '../../../runtime/agent-session/records/agent-session-recovery-capsule'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase,
  openTestAgentSessionRecordStore
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import {
  StructuredAgentSessionSendSettlement,
  type SendSettlementJournal
} from '../delivery/structured-agent-session-send-settlement'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { claudeAndCodexDeclared } from '../providers/testing/structured-agent-session-adapter-router.test-fixture'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import { settledVerdict } from './structured-agent-session-continuation-verdict'
import { RESTART_CONTINUATION_UNANSWERED } from './structured-agent-session-restart-continuation'
import type { StructuredAgentSessionRestartOfferSession } from './structured-agent-session-restart-offer-withdrawal'
import { createStructuredAgentSessionRestartResume } from './structured-agent-session-restart-resume-host'
import { structuredAgentSessionRestartResumeSurfaces } from './structured-agent-session-restart-resume-wiring'

const BASE_TIME = 1_800_000_000_000
const WORKSPACE_ID = 'workspace-restart-deadline'

const roots: string[] = []
const openJournals: SqlAgentSessionJournal[] = []
const openSettlements: StructuredAgentSessionSendSettlement[] = []

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const settlement of openSettlements.splice(0)) {
    settlement.closeAll()
  }
  await Promise.allSettled(openJournals.splice(0).map((journal) => journal.close()))
  await closeTestAgentSessionRecordStores()
  for (const root of roots.splice(0)) {
    await rm(root, { recursive: true, force: true })
  }
})

type SessionBehavior =
  | 'unknown'
  | 'offline'
  | 'accept'
  | 'reject'
  | 'attempt-ended-unanswered'
  | 'hang'
  | 'slow-handover'

type HarnessSession = {
  sessionId: string
  fence: number
  journal: SqlAgentSessionJournal
  entry: StructuredAgentSessionRestartOfferSession
  marker: AgentSessionResumeMarker
  clientMessageId?: string
}

async function createRestartHarness(input: {
  sessions: readonly {
    sessionId: string
    behavior: SessionBehavior
    queuedPause?: true
    delayMs?: number
  }[]
  answerWaitMs: number
  fastDispatchedTimeout?: true
  onPublishStatus?: (sessionId: string, phase: string | undefined) => void
}) {
  const root = await mkdtemp(join(tmpdir(), 'orca-restart-deadline-'))
  roots.push(root)
  let clock = BASE_TIME
  const now = () => {
    clock += 10
    return clock
  }

  const store = await openTestAgentSessionRecordStore(root)
  const journalDatabase = await openTestAgentSessionDatabase(root)
  const capsule = new AgentSessionRecoveryCapsule(root)
  const sessionsMap = new Map<string, StructuredAgentSessionRestartOfferSession>()
  const byId = new Map<string, HarnessSession>()
  const otherAccount = new Set<string>()
  const attempts: string[] = []
  const behaviors = new Map<string, SessionBehavior>()
  const delays = new Map<string, number | undefined>()
  const endedSessions = new Set<string>()
  const publishedPhases = new Map<string, string[]>()
  const handedOverSessions = new Set<string>()
  const answeredSettlementWaits = new Map<string, number>()

  for (const [index, spec] of input.sessions.entries()) {
    const providerSessionId = `prov-${spec.sessionId}`
    const reserved = await store.reserveOwner({
      sessionId: spec.sessionId,
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: WORKSPACE_ID,
        workspaceKind: 'git-worktree'
      },
      provider: 'claude',
      accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/.claude' },
      expectedFence: null,
      spawnToken: `spawn-${index}`,
      claimKeyId: 'key-1',
      handoffOperationId: null,
      probe: { outcome: 'reservation-unused' },
      operation: {
        callerKey: 'client-1',
        operationId: `${BASE_TIME + index}-${'1'.repeat(32)}`,
        fingerprint: `fp-${index}`
      },
      now: now()
    })
    const fence = reserved.record.lease.runtimeFence
    await store.commitProcessIdentity({
      sessionId: spec.sessionId,
      fence,
      process: {
        hostId: 'local',
        pid: 4100 + index,
        processStartTimeMs: BASE_TIME,
        spawnToken: `spawn-${index}`
      },
      now: now()
    })
    await store.proveOwner({
      sessionId: spec.sessionId,
      fence,
      link: {
        linkId: `link-${index}`,
        handle: claudeProviderHandle(providerSessionId, null),
        origin: 'created',
        mintedAtFence: fence,
        observedAt: now()
      },
      now: now()
    })

    const journal = await SqlAgentSessionJournal.open({
      database: journalDatabase,
      identity: {
        sessionId: spec.sessionId,
        workspaceId: WORKSPACE_ID,
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle(providerSessionId, null)
      },
      now
    })
    openJournals.push(journal)

    await journal.appendItem(
      { provider: 'claude', sessionId: providerSessionId, uuid: `prompt-${spec.sessionId}` },
      { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'finish the build' }] },
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
    if (spec.queuedPause) {
      await journal.queuedMessages.insert({
        messageId: `queued-${spec.sessionId}`,
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'queued next' }] },
        deliveryMode: 'queue'
      })
      await journal.markQueueReopen(fence, 'restart')
    }

    const entry: StructuredAgentSessionRestartOfferSession = {
      journal,
      child: null
    }
    sessionsMap.set(spec.sessionId, entry)
    behaviors.set(spec.sessionId, spec.behavior)
    delays.set(spec.sessionId, spec.delayMs)
    const marker: AgentSessionResumeMarker = {
      sessionId: spec.sessionId,
      work: { kind: 'turn', id: `turn-${spec.sessionId}` },
      recordedAt: now(),
      trigger: 'quit',
      providerHandleRoot: `claude:${JSON.stringify(providerSessionId)}`,
      teardownId: 'teardown-1',
      latestUserItemId: null,
      journalCursor: journal.cursor()
    }
    byId.set(spec.sessionId, { sessionId: spec.sessionId, fence, journal, entry, marker })
  }

  await capsule.record(
    [...byId.values()].map((item) => item.marker),
    now()
  )

  const settlementJournal = (sessionId: string): SendSettlementJournal => {
    const item = byId.get(sessionId)
    if (!item) {
      return {
        submission: async (clientMessageId) => ({
          clientMessageId,
          fence: 1,
          payloadFingerprint: 'filler',
          dispatchState: 'pending',
          providerItemId: null,
          reason: null,
          submittedAt: BASE_TIME,
          resolvedAt: null
        }),
        cursor: async () => ({ epoch: 'filler', sequence: 0 }),
        activeTurnId: () => null
      }
    }
    return {
      submission: (id) => item.journal.reads.submission(id),
      attemptEnded: () => endedSessions.has(sessionId),
      cursor: () => item.journal.reads.cursor(),
      activeTurnId: () => null
    }
  }
  const settlement = new StructuredAgentSessionSendSettlement(settlementJournal)
  openSettlements.push(settlement)

  let activeSettlementWaits = 0

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: candidate eligibility checks only provider support via supportsRecord/supports.
  const adapter = {
    supports: () => true,
    supportsRecord: () => true
  } as unknown as StructuredAgentSessionAdapter

  const wiredSurfaces = structuredAgentSessionRestartResumeSurfaces(
    {
      revealSession: async () => ({ readable: true }),
      send: async (_caller, params) => {
        await params.beforeRun?.()
        const {
          sessionId,
          clientOperationId: clientMessageId,
          payloadFingerprint
        } = params.envelope
        const item = byId.get(sessionId)!
        item.clientMessageId = clientMessageId
        await item.journal.appendSubmission({
          clientMessageId,
          payloadFingerprint,
          body: params.body,
          fence: item.fence,
          handoverRecorded: true,
          origin: 'host'
        })
        const behavior = behaviors.get(sessionId)!
        attempts.push(sessionId)
        if (behavior === 'offline') {
          await item.journal.resolveDispatch({
            clientMessageId,
            state: 'rejected',
            recovered: true,
            ...agentSessionFailureWords(agentSessionFailureFact('startFailed'), {
              surface: 'rejection'
            }),
            fence: item.fence
          })
        } else if (behavior === 'slow-handover') {
          setTimeout(() => {
            void item.journal
              .resolveDispatch({
                clientMessageId,
                state: 'pending',
                turnScope: AGENT_JOURNAL_THREAD_SCOPE,
                fence: item.fence
              })
              .then(() => {
                handedOverSessions.add(sessionId)
                return item.journal.resolveDispatch({
                  clientMessageId,
                  state: 'accepted',
                  providerIdentity: {
                    provider: 'claude',
                    sessionId: `prov-${sessionId}`,
                    uuid: `msg-${sessionId}`
                  },
                  fence: item.fence
                })
              })
              .then(() => settlement.publish(sessionId, settlementJournal(sessionId)))
          }, 350)
        } else {
          await item.journal.resolveDispatch({
            clientMessageId,
            state: 'pending',
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            fence: item.fence
          })
          handedOverSessions.add(sessionId)
          settlement.publish(sessionId, settlementJournal(sessionId))
        }
        const delayMs = delays.get(sessionId) ?? 10
        const schedule = (fn: () => Promise<void>) =>
          delayMs === 0 ? fn() : void setTimeout(() => void fn(), delayMs)
        if (behavior === 'unknown') {
          await item.journal.resolveDispatch({
            clientMessageId,
            state: 'unknown',
            reason: 'no answer',
            fence: item.fence
          })
          settlement.publish(sessionId, settlementJournal(sessionId))
        } else if (behavior === 'accept') {
          await schedule(() =>
            item.journal
              .resolveDispatch({
                clientMessageId,
                state: 'accepted',
                providerIdentity: {
                  provider: 'claude',
                  sessionId: `prov-${sessionId}`,
                  uuid: `msg-${sessionId}`
                },
                fence: item.fence
              })
              .then(() => settlement.publish(sessionId, settlementJournal(sessionId)))
          )
        } else if (behavior === 'reject') {
          await schedule(() =>
            item.journal
              .resolveDispatch({
                clientMessageId,
                state: 'rejected',
                ...agentSessionFailureWords(agentSessionFailureFact('writeFailed'), {
                  surface: 'rejection'
                }),
                fence: item.fence
              })
              .then(() => settlement.publish(sessionId, settlementJournal(sessionId)))
          )
        } else if (behavior === 'attempt-ended-unanswered') {
          setTimeout(() => {
            endedSessions.add(sessionId)
            settlement.publish(sessionId, settlementJournal(sessionId))
          }, 5)
        }
        const submission = await item.journal.reads.submission(clientMessageId)
        return {
          ok: true,
          replayed: false,
          fence: item.fence,
          cursor: item.journal.cursor(),
          value: { clientMessageId, submission: submission! }
        }
      },
      waitForSendSettlement: (sessionId, clientMessageId, options) => {
        activeSettlementWaits += 1
        if ((options.until ?? 'answered') === 'answered') {
          answeredSettlementWaits.set(sessionId, (answeredSettlementWaits.get(sessionId) ?? 0) + 1)
        }
        return settlement
          .wait(
            sessionId,
            clientMessageId,
            input.fastDispatchedTimeout && options.until === 'dispatched'
              ? { ...options, budgetMs: 15 }
              : options
          )
          .finally(() => {
            activeSettlementWaits -= 1
          })
      }
    },
    now
  )

  const restartResume = createStructuredAgentSessionRestartResume(
    {
      store,
      adapter,
      recoveryCapsule: capsule,
      launchAccountHome: async (record) =>
        otherAccount.has(record.sessionId)
          ? { variable: 'CLAUDE_CONFIG_DIR', path: '/home/dev/other' }
          : record.accountHome,
      logger: createStructuredAgentSessionLogger(),
      agents: claudeAndCodexDeclared(),
      journalDatabase
    },
    sessionsMap,
    {
      ...wiredSurfaces,
      readChildWork: () => undefined,
      childWorkOpen: () => false,
      publishStatus: (sessionId) => {
        const phase = sessionsMap.get(sessionId)?.restartResume?.phase
        input.onPublishStatus?.(sessionId, phase)
        if (phase) {
          const list = publishedPhases.get(sessionId) ?? []
          list.push(phase)
          publishedPhases.set(sessionId, list)
        }
      },
      answerWaitMs: input.answerWaitMs
    }
  )

  return {
    restartResume,
    attempts,
    otherAccount,
    behaviors,
    byId,
    capsule,
    settlement,
    settlementJournal,
    publishedPhases,
    handedOverSessions,
    answeredSettlementWaits,
    activeSettlementWaits: () => activeSettlementWaits
  }
}

it('only retries automatic starts before handover and delivers once after a 135 second outage', async () => {
  const { restartResume, attempts, behaviors, byId, otherAccount } = await createRestartHarness({
    sessions: [
      { sessionId: 'chat-worker', behavior: 'offline', delayMs: 0 },
      { sessionId: 'chat-dismissed', behavior: 'offline' },
      { sessionId: 'chat-stopped', behavior: 'offline' },
      { sessionId: 'chat-account', behavior: 'offline' },
      { sessionId: 'chat-person', behavior: 'offline' },
      { sessionId: 'chat-manual', behavior: 'offline' },
      { sessionId: 'chat-handed', behavior: 'reject', delayMs: 0 },
      { sessionId: 'chat-unknown', behavior: 'unknown' },
      { sessionId: 'chat-delivered', behavior: 'accept', delayMs: 0 }
    ],
    answerWaitMs: 500
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await restartResume.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  expect(attempts).toHaveLength(9)
  otherAccount.add('chat-account')
  const result = restartResume.startRetryResult('chat-worker')
  const dismissed = restartResume.startRetryResult('chat-dismissed')
  const stopped = restartResume.startRetryResult('chat-stopped')
  const person = byId.get('chat-person')!
  await person.journal.appendSubmission({
    clientMessageId: 'personal-message',
    payloadFingerprint: 'personal',
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'do something else' }] },
    fence: person.fence,
    handoverRecorded: true,
    origin: 'client'
  })
  await person.journal.resolveDispatch({
    clientMessageId: 'personal-message',
    state: 'rejected',
    ...agentSessionFailureWords(agentSessionFailureFact('startFailed'), { surface: 'rejection' }),
    fence: person.fence
  })
  await restartResume.dismiss(['chat-dismissed'])
  restartResume.cancelStartRetry('chat-stopped')
  await restartResume.continueAfterRestart(['chat-manual'], 'person')
  expect(await dismissed).toBe(false)
  expect(await stopped).toBe(false)
  attempts.length = 0
  await vi.advanceTimersByTimeAsync(59_999)
  expect(attempts).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  const worker = byId.get('chat-worker')!
  await vi.waitFor(() => {
    expect(attempts).toEqual(['chat-worker'])
    expect(worker.entry.restartResume).toBeUndefined()
  })
  await vi.advanceTimersByTimeAsync(75_000)
  behaviors.set('chat-worker', 'accept')
  expect(attempts).toEqual(['chat-worker'])
  await vi.advanceTimersByTimeAsync(105_000)
  await vi.waitFor(() => {
    expect(attempts).toEqual(['chat-worker', 'chat-worker'])
    expect(worker.entry.restartResume).toBeUndefined()
  })
  expect(await result).toBe(true)
  await vi.advanceTimersByTimeAsync(600_000)
  expect(attempts).toEqual(['chat-worker', 'chat-worker'])
  const last = await worker.journal.reads.submission(worker.clientMessageId!)
  expect(last?.dispatchState).toBe('accepted')
  const failures = await restartResume.listFailures()
  expect(failures.some((row) => row.sessionId === 'chat-worker')).toBe(false)
  const own = await person.journal.reads.submission('personal-message')
  expect(own?.dispatchState).toBe('rejected')
})

it('keeps the cut pending across both failed starts until retries run out', async () => {
  const { restartResume, attempts, byId } = await createRestartHarness({
    sessions: [{ sessionId: 'chat-worker', behavior: 'offline' }],
    answerWaitMs: 500
  })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await restartResume.continueAfterRestart(undefined, 'launch', undefined, { automatic: true })
  const results: boolean[] = []
  const done = restartResume.startRetryResult('chat-worker')?.then((value) => results.push(value))
  await vi.advanceTimersByTimeAsync(60_000)
  await vi.waitFor(() => {
    expect(attempts).toHaveLength(2)
    expect(byId.get('chat-worker')!.entry.restartResume).toBeUndefined()
  })
  expect(results).toEqual([])
  await vi.advanceTimersByTimeAsync(180_000)
  await done
  expect(results).toEqual([false])
  await vi.advanceTimersByTimeAsync(600_000)
  expect(attempts).toHaveLength(3)
})

describe('restart resume bounded post-handover deadline invariants', () => {
  it('settles fast, refused, attemptEnded synthetic-unknown, and stuck chats cleanly at the deadline', async () => {
    const harness = await createRestartHarness({
      sessions: [
        { sessionId: 'chat-fast', behavior: 'accept' },
        { sessionId: 'chat-refused', behavior: 'reject' },
        { sessionId: 'chat-ended', behavior: 'attempt-ended-unanswered' },
        { sessionId: 'chat-stuck', behavior: 'hang' }
      ],
      answerWaitMs: 300,
      fastDispatchedTimeout: true
    })

    const result = await harness.restartResume.continueAfterRestart(undefined, 'owner-1')

    const bySession = new Map(result.continued.map((entry) => [entry.sessionId, entry]))
    expect(bySession.get('chat-fast')?.outcome).toBe('continued')
    expect(bySession.get('chat-refused')?.outcome).toBe('refused')
    expect(bySession.get('chat-ended')?.outcome).toBe('unknown')
    expect(bySession.get('chat-stuck')?.outcome).toBe('unknown')

    const fastItem = harness.byId.get('chat-fast')!
    const refusedItem = harness.byId.get('chat-refused')!
    const endedItem = harness.byId.get('chat-ended')!
    const stuckItem = harness.byId.get('chat-stuck')!

    expect(
      (await fastItem.journal.reads.submission(fastItem.clientMessageId!))?.dispatchState
    ).toBe('accepted')
    expect(
      (await refusedItem.journal.reads.submission(refusedItem.clientMessageId!))?.dispatchState
    ).toBe('rejected')

    const endedSubmission = await endedItem.journal.reads.submission(endedItem.clientMessageId!)
    expect(endedSubmission?.dispatchState).toBe('unknown')
    expect(endedSubmission?.reason).toBe(RESTART_CONTINUATION_UNANSWERED)

    const stuckSubmission = await stuckItem.journal.reads.submission(stuckItem.clientMessageId!)
    expect(stuckSubmission?.dispatchState).toBe('unknown')
    expect(stuckSubmission?.reason).toBe(RESTART_CONTINUATION_UNANSWERED)

    expect(harness.publishedPhases.get('chat-fast')).toContain('continued')
    expect(harness.publishedPhases.get('chat-refused')).toContain('refused')
    expect(harness.publishedPhases.get('chat-ended')).toContain('unconfirmed')
    expect(harness.publishedPhases.get('chat-stuck')).toContain('unconfirmed')

    const failedBySession = new Map(
      (result.failed ?? []).map((row) => [row.sessionId, row.outcome])
    )
    expect(failedBySession.has('chat-fast')).toBe(false)
    expect(failedBySession.get('chat-refused')).toBe('refused')
    expect(failedBySession.get('chat-ended')).toBe('unconfirmed')
    expect(failedBySession.get('chat-stuck')).toBe('unconfirmed')

    // Late provider acceptance still transitions unknown -> accepted and retires the unconfirmed failure.
    await stuckItem.journal.resolveDispatch({
      clientMessageId: stuckItem.clientMessageId!,
      state: 'accepted',
      providerIdentity: { provider: 'claude', sessionId: 'prov-chat-stuck', uuid: 'late-stuck' },
      fence: stuckItem.fence
    })
    expect(
      (await stuckItem.journal.reads.submission(stuckItem.clientMessageId!))?.dispatchState
    ).toBe('accepted')
    const remainingFailures = await harness.restartResume.listFailures()
    expect(remainingFailures.some((row) => row.sessionId === 'chat-stuck')).toBe(false)
  })

  it('lifts the restart queue hold on continued, refused, and deadline-unanswered outcomes', async () => {
    const harness = await createRestartHarness({
      sessions: [
        { sessionId: 'queue-continued', behavior: 'accept', queuedPause: true },
        { sessionId: 'queue-refused', behavior: 'reject', queuedPause: true },
        { sessionId: 'queue-deadline', behavior: 'hang', queuedPause: true }
      ],
      answerWaitMs: 300
    })

    for (const sessionId of ['queue-continued', 'queue-refused', 'queue-deadline']) {
      const pausesBefore = await harness.byId.get(sessionId)!.journal.queuedMessages.pauses()
      expect(pausesBefore.some((pause) => pause.reason === 'restarted')).toBe(true)
    }

    const result = await harness.restartResume.continueAfterRestart(undefined, 'owner-queue')
    const outcomes = new Map(result.continued.map((entry) => [entry.sessionId, entry.outcome]))
    expect(outcomes.get('queue-continued')).toBe('continued')
    expect(outcomes.get('queue-refused')).toBe('refused')
    expect(outcomes.get('queue-deadline')).toBe('unknown')

    for (const sessionId of ['queue-continued', 'queue-refused', 'queue-deadline']) {
      const pausesAfter = await harness.byId.get(sessionId)!.journal.queuedMessages.pauses()
      expect(pausesAfter.some((pause) => pause.reason === 'restarted')).toBe(false)
    }
  })

  it('clears SendSettlement waiters to zero at deadline, clears deadline timers on early completion, and skips empty capsule writes', async () => {
    // Part 1: deadline aborts all stuck waiters and skips empty completeResume.
    const stuckHarness = await createRestartHarness({
      sessions: [
        { sessionId: 'chat-stuck-a', behavior: 'hang' },
        { sessionId: 'chat-stuck-b', behavior: 'hang' }
      ],
      answerWaitMs: 120
    })
    const stuckSetTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const stuckClearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const completeSpy = vi.spyOn(stuckHarness.capsule, 'completeResume')
    const failSpy = vi.spyOn(stuckHarness.capsule, 'failResume')

    await stuckHarness.restartResume.continueAfterRestart(undefined, 'owner-stuck')

    for (const sessionId of ['chat-stuck-a', 'chat-stuck-b']) {
      expect(stuckHarness.answeredSettlementWaits.get(sessionId)).toBeGreaterThanOrEqual(1)
    }
    expect(stuckHarness.activeSettlementWaits()).toBe(0)
    const probeReads = vi.fn()
    const probeJournal: SendSettlementJournal = {
      submission: async (id) => {
        probeReads(id)
        return undefined
      },
      cursor: async () => ({ epoch: 'e', sequence: 0 }),
      activeTurnId: () => null
    }
    stuckHarness.settlement.publish('chat-stuck-a', probeJournal)
    stuckHarness.settlement.publish('chat-stuck-b', probeJournal)
    await new Promise((resolve) => setImmediate(resolve))
    expect(probeReads).not.toHaveBeenCalled()
    // Zero MAX_TIMER_DELAY_MS timers are created; every SendSettlement waiter timer is bounded and cleared.
    const maxDelayTimers = stuckSetTimeoutSpy.mock.calls.filter(
      ([, delay]) => delay === MAX_TIMER_DELAY_MS
    )
    expect(maxDelayTimers).toHaveLength(0)
    const boundedWaiterTimerIndices = stuckSetTimeoutSpy.mock.calls.flatMap(([, delay], index) =>
      delay === 120 ? [index] : []
    )
    expect(boundedWaiterTimerIndices.length).toBeGreaterThanOrEqual(2)
    expect(completeSpy).not.toHaveBeenCalled()
    expect(failSpy).toHaveBeenCalledTimes(1)
    stuckSetTimeoutSpy.mockRestore()
    stuckClearTimeoutSpy.mockRestore()

    // Part 2: early completion clears both the SendSettlement waiter timer and the deadline timer in finally, and skips empty failResume.
    const fastHarness = await createRestartHarness({
      sessions: [{ sessionId: 'chat-fast-only', behavior: 'accept' }],
      answerWaitMs: 60_000
    })
    const fastCompleteSpy = vi.spyOn(fastHarness.capsule, 'completeResume')
    const fastFailSpy = vi.spyOn(fastHarness.capsule, 'failResume')
    const fastSetTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const fastClearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    const result = await fastHarness.restartResume.continueAfterRestart(undefined, 'owner-fast')

    expect(result.continued).toEqual([{ sessionId: 'chat-fast-only', outcome: 'continued' }])
    expect(fastHarness.activeSettlementWaits()).toBe(0)
    fastHarness.settlement.publish('chat-fast-only', probeJournal)
    await new Promise((resolve) => setImmediate(resolve))
    expect(probeReads).not.toHaveBeenCalled()
    const fastSixtySecondIndices = fastSetTimeoutSpy.mock.calls.flatMap(([, delay], index) =>
      delay === 60_000 ? [index] : []
    )
    expect(fastSixtySecondIndices.length).toBeGreaterThanOrEqual(2)
    for (const index of fastSixtySecondIndices) {
      const handle = fastSetTimeoutSpy.mock.results[index]?.value
      expect(fastClearTimeoutSpy.mock.calls.some(([arg]) => arg === handle)).toBe(true)
    }
    expect(fastCompleteSpy).toHaveBeenCalledTimes(1)
    expect(fastFailSpy).not.toHaveBeenCalled()
  })

  it('bounds each handed-over chat independently of slow sibling handovers', async () => {
    let settledBeforeSlowHandover = false
    const harness = await createRestartHarness({
      sessions: [
        { sessionId: 'chat-early-stuck', behavior: 'hang' },
        { sessionId: 'chat-slow-handover', behavior: 'slow-handover' }
      ],
      answerWaitMs: 80,
      onPublishStatus: (sessionId, phase) => {
        if (
          sessionId === 'chat-early-stuck' &&
          phase === 'unconfirmed' &&
          !harness.handedOverSessions.has('chat-slow-handover')
        ) {
          settledBeforeSlowHandover = true
        }
      }
    })

    const result = await harness.restartResume.continueAfterRestart(undefined, 'owner-audit-p1')

    expect(settledBeforeSlowHandover).toBe(true)
    const outcomes = new Map(result.continued.map((entry) => [entry.sessionId, entry.outcome]))
    expect(outcomes.get('chat-early-stuck')).toBe('unknown')
    expect(outcomes.get('chat-slow-handover')).toBe('continued')
    const earlyItem = harness.byId.get('chat-early-stuck')!
    expect(
      (await earlyItem.journal.reads.submission(earlyItem.clientMessageId!))?.dispatchState
    ).toBe('unknown')
  })

  it('keeps pending waits open until the answer budget when the shared settlement pool is full, while completing terminal verdicts immediately', async () => {
    const prepareFullPool = async ({
      byId,
      settlement
    }: Awaited<ReturnType<typeof createRestartHarness>>) => {
      // A cold SQL reader for the second chat can outlast the first chat's answer budget.
      await Promise.all([...byId.values()].map(({ journal }) => journal.reads.cursor()))
      for (let s = 0; s < 16; s += 1) {
        for (let w = 0; w < 64; w += 1) {
          void settlement
            .wait(`pool-filler-${s}`, `filler-msg-${w}`, { budgetMs: 60_000 })
            .catch(() => undefined)
        }
      }
    }

    // Immediate completion for already-accepted and already-rejected verdicts even when the pool is full.
    const terminalHarness = await createRestartHarness({
      sessions: [
        { sessionId: 'chat-pool-immediate-accept', behavior: 'accept', delayMs: 0 },
        { sessionId: 'chat-pool-immediate-reject', behavior: 'reject', delayMs: 0 }
      ],
      answerWaitMs: 5_000
    })
    await prepareFullPool(terminalHarness)

    const terminalStart = performance.now()
    const terminalResult = await terminalHarness.restartResume.continueAfterRestart(
      undefined,
      'owner-pool-terminal'
    )
    const terminalBySession = new Map(terminalResult.continued.map((e) => [e.sessionId, e.outcome]))
    expect(terminalBySession.get('chat-pool-immediate-accept')).toBe('continued')
    expect(terminalBySession.get('chat-pool-immediate-reject')).toBe('refused')
    expect(performance.now() - terminalStart).toBeLessThan(1_000)
    expect(terminalHarness.activeSettlementWaits()).toBe(0)

    const pendingIds = ['chat-pool-delayed-accept', 'chat-pool-hang'] as const
    const pendingHarness = await createRestartHarness({
      sessions: pendingIds.map((sessionId) => ({ sessionId, behavior: 'hang', queuedPause: true })),
      answerWaitMs: 400
    })
    await prepareFullPool(pendingHarness)

    const pendingStart = performance.now()
    const runPromise = pendingHarness.restartResume.continueAfterRestart(
      undefined,
      'owner-pool-pending'
    )
    try {
      await vi.waitFor(
        () => {
          for (const sessionId of pendingIds) {
            expect(pendingHarness.handedOverSessions.has(sessionId)).toBe(true)
            expect(
              pendingHarness.answeredSettlementWaits.get(sessionId) ?? 0
            ).toBeGreaterThanOrEqual(2)
          }
          expect(pendingHarness.activeSettlementWaits()).toBe(0)
        },
        { interval: 10 }
      )
      for (const sessionId of pendingIds) {
        const item = pendingHarness.byId.get(sessionId)!
        expect((await item.journal.reads.submission(item.clientMessageId!))?.dispatchState).toBe(
          'pending'
        )
        expect(
          (await item.journal.queuedMessages.pauses()).some((p) => p.reason === 'restarted')
        ).toBe(true)
      }

      // Provider accepts one chat mid-budget while the shared settlement pool is still full.
      const delayedItem = pendingHarness.byId.get('chat-pool-delayed-accept')!
      await delayedItem.journal.resolveDispatch({
        clientMessageId: delayedItem.clientMessageId!,
        state: 'accepted',
        providerIdentity: {
          provider: 'claude',
          sessionId: 'prov-chat-pool-delayed-accept',
          uuid: 'msg-chat-pool-delayed-accept'
        },
        fence: delayedItem.fence
      })
      pendingHarness.settlement.publish(
        'chat-pool-delayed-accept',
        pendingHarness.settlementJournal('chat-pool-delayed-accept')
      )

      const pendingResult = await runPromise
      const pendingBySession = new Map(pendingResult.continued.map((e) => [e.sessionId, e.outcome]))
      expect(pendingBySession.get('chat-pool-delayed-accept')).toBe('continued')
      expect(pendingBySession.get('chat-pool-hang')).toBe('unknown')
      expect(performance.now() - pendingStart).toBeGreaterThanOrEqual(300)
      expect(pendingHarness.activeSettlementWaits()).toBe(0)
      expect(
        (await delayedItem.journal.reads.submission(delayedItem.clientMessageId!))?.dispatchState
      ).toBe('accepted')
      const hangItem = pendingHarness.byId.get('chat-pool-hang')!
      const hangSub = await hangItem.journal.reads.submission(hangItem.clientMessageId!)
      expect(hangSub?.dispatchState).toBe('unknown')
      expect(hangSub?.reason).toBe(RESTART_CONTINUATION_UNANSWERED)
      for (const sessionId of pendingIds) {
        expect(
          (await pendingHarness.byId.get(sessionId)!.journal.queuedMessages.pauses()).some(
            (p) => p.reason === 'restarted'
          )
        ).toBe(false)
      }
    } finally {
      await runPromise.catch(() => undefined)
    }
  })

  it('completes after one check without spinning retries when budgetMs is NaN or non-finite', async () => {
    for (const budgetMs of [Number.NaN, 0, -50, Number.POSITIVE_INFINITY]) {
      const awaitSettlement = vi.fn(async () => undefined)
      const awaitDispatched = vi.fn(async () => undefined)
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      try {
        const outcome = await settledVerdict(
          { awaitSettlement, awaitDispatched },
          'chat-non-finite',
          'msg-non-finite',
          { dispatchState: 'pending' },
          undefined,
          budgetMs
        )
        expect(outcome).toEqual({ sessionId: 'chat-non-finite', outcome: 'pending' })
        expect(awaitSettlement).toHaveBeenCalledTimes(1)
        expect(awaitDispatched).not.toHaveBeenCalled()
        expect(setTimeoutSpy).not.toHaveBeenCalled()
      } finally {
        setTimeoutSpy.mockRestore()
      }
    }
  })
})
