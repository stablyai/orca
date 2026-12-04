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
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { settledVerdict } from './structured-agent-session-continuation-verdict'
import {
  continuationDeps,
  RESTART_CONTINUATION_UNANSWERED,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost
} from './structured-agent-session-restart-continuation'
import type { StructuredAgentSessionRestartOfferSession } from './structured-agent-session-restart-offer-withdrawal'
import { createStructuredAgentSessionRestartResume } from './structured-agent-session-restart-resume-host'
import { structuredAgentSessionRestartResumeSurfaces } from './structured-agent-session-restart-resume-wiring'

const BASE_TIME = 1_800_000_000_000
const WORKSPACE_ID = 'workspace-restart-deadline'

const roots: string[] = []
const openJournals: SqlAgentSessionJournal[] = []
const openSettlements: StructuredAgentSessionSendSettlement[] = []

afterEach(async () => {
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

type SessionBehavior = 'accept' | 'reject' | 'attempt-ended-unanswered' | 'hang'

type HarnessSession = {
  sessionId: string
  fence: number
  journal: SqlAgentSessionJournal
  entry: StructuredAgentSessionRestartOfferSession
  marker: AgentSessionResumeMarker
  clientMessageId?: string
}

async function createRestartHarness(input: {
  sessions: readonly { sessionId: string; behavior: SessionBehavior; queuedPause?: true }[]
  answerWaitMs: number
  fastDispatchedTimeout?: true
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
  const behaviors = new Map<string, SessionBehavior>()
  const endedSessions = new Set<string>()
  const publishedPhases = new Map<string, string[]>()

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
      await journal.markQueueReopen(fence)
    }

    const entry: StructuredAgentSessionRestartOfferSession = {
      journal,
      child: null
    }
    sessionsMap.set(spec.sessionId, entry)
    behaviors.set(spec.sessionId, spec.behavior)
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
    const item = byId.get(sessionId)!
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
  let peakSettlementWaits = 0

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
        await item.journal.resolveDispatch({
          clientMessageId,
          state: 'pending',
          turnScope: AGENT_JOURNAL_THREAD_SCOPE,
          fence: item.fence
        })
        settlement.publish(sessionId, settlementJournal(sessionId))
        const behavior = behaviors.get(sessionId)!
        if (behavior === 'accept') {
          setTimeout(() => {
            void item.journal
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
          }, 10)
        } else if (behavior === 'reject') {
          setTimeout(() => {
            void item.journal
              .resolveDispatch({
                clientMessageId,
                state: 'rejected',
                ...agentSessionFailureWords(agentSessionFailureFact('writeFailed'), {
                  surface: 'rejection'
                }),
                fence: item.fence
              })
              .then(() => settlement.publish(sessionId, settlementJournal(sessionId)))
          }, 10)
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
        peakSettlementWaits = Math.max(peakSettlementWaits, activeSettlementWaits)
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
    byId,
    capsule,
    settlement,
    settlementJournal,
    publishedPhases,
    activeSettlementWaits: () => activeSettlementWaits,
    peakSettlementWaits: () => peakSettlementWaits
  }
}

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

  it('moves durable dispatchState pending -> unknown only when handedOverAt is set, leaving host-held sends untouched', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-restart-held-'))
    roots.push(root)
    let clock = BASE_TIME
    const now = () => {
      clock += 10
      return clock
    }
    const journalDatabase = await openTestAgentSessionDatabase(root)
    const openChat = async (sessionId: string) => {
      const journal = await SqlAgentSessionJournal.open({
        database: journalDatabase,
        identity: {
          sessionId,
          workspaceId: WORKSPACE_ID,
          hostId: 'local',
          agent: 'claude',
          providerHandle: claudeProviderHandle(`prov-${sessionId}`, null)
        },
        now
      })
      openJournals.push(journal)
      return journal
    }

    const handedOverJournal = await openChat('chat-handed-over')
    const hostHeldVerdictJournal = await openChat('chat-host-held-verdict')
    const hostHeldDeadlineJournal = await openChat('chat-host-held-deadline')
    const sessions = new Map([
      ['chat-handed-over', { journal: handedOverJournal }],
      ['chat-host-held-verdict', { journal: hostHeldVerdictJournal }],
      ['chat-host-held-deadline', { journal: hostHeldDeadlineJournal }]
    ])

    const clientMessageIds = new Map<string, string>()
    const host: Omit<StructuredAgentSessionContinuationHost, 'stillResumable'> = {
      sessions,
      conversationFence: () => 1,
      send: async ({ envelope, body }) => {
        const journal = sessions.get(envelope.sessionId)!.journal
        clientMessageIds.set(envelope.sessionId, envelope.clientOperationId)
        await journal.appendSubmission({
          clientMessageId: envelope.clientOperationId,
          payloadFingerprint: envelope.payloadFingerprint,
          body,
          fence: 1,
          handoverRecorded: true,
          origin: 'host'
        })
        if (envelope.sessionId === 'chat-handed-over') {
          await journal.resolveDispatch({
            clientMessageId: envelope.clientOperationId,
            state: 'pending',
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            fence: 1
          })
        }
        const submission = await journal.reads.submission(envelope.clientOperationId)
        return {
          ok: true,
          replayed: false,
          fence: 1,
          cursor: journal.cursor(),
          value: { clientMessageId: envelope.clientOperationId, submission: submission! }
        }
      },
      awaitSendHandedOver: async (sessionId, clientMessageId) => {
        const submission = await sessions.get(sessionId)!.journal.reads.submission(clientMessageId)
        return submission ? { value: { clientMessageId, submission } } : undefined
      },
      awaitSendSettlement: async () => undefined,
      awaitSendDispatched: async () => undefined,
      logger: createStructuredAgentSessionLogger(),
      now
    }

    const handedStarted = await startStructuredAgentSessionContinuation(
      continuationDeps(host, async () => true),
      'chat-handed-over',
      {},
      'cont-handed-over'
    )
    expect('verdict' in handedStarted).toBe(true)
    if ('verdict' in handedStarted) {
      await handedStarted.settleUnanswered()
    }

    const heldVerdictStarted = await startStructuredAgentSessionContinuation(
      continuationDeps(host, async () => true),
      'chat-host-held-verdict',
      {},
      'cont-host-held-verdict'
    )
    expect('verdict' in heldVerdictStarted).toBe(true)
    if ('verdict' in heldVerdictStarted) {
      await heldVerdictStarted.verdict()
    }

    const heldDeadlineStarted = await startStructuredAgentSessionContinuation(
      continuationDeps(host, async () => true),
      'chat-host-held-deadline',
      {},
      'cont-host-held-deadline'
    )
    expect('verdict' in heldDeadlineStarted).toBe(true)
    if ('verdict' in heldDeadlineStarted) {
      // Exercise deadline settleUnanswered() directly on an unclaimed host-held continuation.
      await heldDeadlineStarted.settleUnanswered()
    }

    const handedSubmission = await handedOverJournal.reads.submission(
      clientMessageIds.get('chat-handed-over')!
    )
    expect(handedSubmission?.handedOverAt).toBeTypeOf('number')
    expect(handedSubmission?.dispatchState).toBe('unknown')
    expect(handedSubmission?.reason).toBe(RESTART_CONTINUATION_UNANSWERED)

    for (const [sessionId, journal] of [
      ['chat-host-held-verdict', hostHeldVerdictJournal],
      ['chat-host-held-deadline', hostHeldDeadlineJournal]
    ] as const) {
      const heldSubmission = await journal.reads.submission(clientMessageIds.get(sessionId)!)
      expect(heldSubmission?.handedOverAt).toBeUndefined()
      expect(heldSubmission?.dispatchState).toBe('pending')
    }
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
      answerWaitMs: 40
    })
    const stuckSetTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    const stuckClearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
    const completeSpy = vi.spyOn(stuckHarness.capsule, 'completeResume')
    const failSpy = vi.spyOn(stuckHarness.capsule, 'failResume')

    await stuckHarness.restartResume.continueAfterRestart(undefined, 'owner-stuck')

    expect(stuckHarness.peakSettlementWaits()).toBeGreaterThanOrEqual(2)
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
    // Every SendSettlement waiter timer created for the stuck chats was cleared on abort.
    const stuckWaiterTimerIndices = stuckSetTimeoutSpy.mock.calls.flatMap(([, delay], index) =>
      delay === MAX_TIMER_DELAY_MS ? [index] : []
    )
    expect(stuckWaiterTimerIndices.length).toBe(2)
    for (const index of stuckWaiterTimerIndices) {
      const handle = stuckSetTimeoutSpy.mock.results[index]?.value
      expect(stuckClearTimeoutSpy.mock.calls.some(([arg]) => arg === handle)).toBe(true)
    }
    expect(completeSpy).not.toHaveBeenCalled()
    expect(failSpy).toHaveBeenCalledTimes(1)
    stuckSetTimeoutSpy.mockRestore()
    stuckClearTimeoutSpy.mockRestore()

    // Part 2: early completion clears the deadline timer in finally and skips empty failResume.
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
    const deadlineIndex = fastSetTimeoutSpy.mock.calls.findIndex(([, delay]) => delay === 60_000)
    expect(deadlineIndex).toBeGreaterThanOrEqual(0)
    const deadlineHandle = fastSetTimeoutSpy.mock.results[deadlineIndex]?.value
    expect(fastClearTimeoutSpy.mock.calls.some(([arg]) => arg === deadlineHandle)).toBe(true)
    expect(fastCompleteSpy).toHaveBeenCalledTimes(1)
    expect(fastFailSpy).not.toHaveBeenCalled()
  })

  it('avoids unhandled rejections on an already-aborted signal and preserves terminal outcomes at the deadline boundary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-restart-race-'))
    roots.push(root)
    let clock = BASE_TIME
    const now = () => {
      clock += 10
      return clock
    }
    const journalDatabase = await openTestAgentSessionDatabase(root)
    const openChat = async (sessionId: string) => {
      const journal = await SqlAgentSessionJournal.open({
        database: journalDatabase,
        identity: {
          sessionId,
          workspaceId: WORKSPACE_ID,
          hostId: 'local',
          agent: 'claude',
          providerHandle: claudeProviderHandle(`prov-${sessionId}`, null)
        },
        now
      })
      openJournals.push(journal)
      return journal
    }

    const abortedJournal = await openChat('chat-pre-aborted')
    const boundaryJournal = await openChat('chat-boundary-accept')
    const lateSqlJournal = await openChat('chat-late-sql-accept')
    const sessions = new Map([
      ['chat-pre-aborted', { journal: abortedJournal }],
      ['chat-boundary-accept', { journal: boundaryJournal }],
      ['chat-late-sql-accept', { journal: lateSqlJournal }]
    ])

    const settlement = new StructuredAgentSessionSendSettlement((sessionId) => {
      const journal = sessions.get(sessionId)!.journal
      return {
        submission: (id) => journal.reads.submission(id),
        cursor: () => journal.reads.cursor(),
        activeTurnId: () => null
      }
    })
    openSettlements.push(settlement)

    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    try {
      // 1. Pre-aborted signal into settledVerdict and started.verdict(signal) must never leak an unhandled rejection.
      const preAborted = new AbortController()
      preAborted.abort()
      const awaitSettlementSpy = vi.fn(
        async (sessionId: string, clientMessageId: string, signal?: AbortSignal) => {
          const res = await settlement.wait(sessionId, clientMessageId, { signal })
          return res?.value && 'submission' in res.value ? res.value.submission : undefined
        }
      )
      const shortCircuited = await settledVerdict(
        {
          awaitSettlement: awaitSettlementSpy,
          awaitDispatched: async () => undefined
        },
        'chat-pre-aborted',
        'msg-pre-aborted',
        { dispatchState: 'pending' },
        preAborted.signal
      )
      expect(shortCircuited).toEqual({ sessionId: 'chat-pre-aborted', outcome: 'pending' })
      expect(awaitSettlementSpy).not.toHaveBeenCalled()

      const clientMessageIds = new Map<string, string>()
      const boundaryController = new AbortController()
      let resolveBoundaryWait:
        | ((result: {
            value: {
              clientMessageId: string
              submission: NonNullable<
                Awaited<ReturnType<SqlAgentSessionJournal['reads']['submission']>>
              >
            }
          }) => void)
        | undefined
      const host: Omit<StructuredAgentSessionContinuationHost, 'stillResumable'> = {
        sessions,
        conversationFence: () => 1,
        send: async ({ envelope, body }) => {
          const journal = sessions.get(envelope.sessionId)!.journal
          clientMessageIds.set(envelope.sessionId, envelope.clientOperationId)
          await journal.appendSubmission({
            clientMessageId: envelope.clientOperationId,
            payloadFingerprint: envelope.payloadFingerprint,
            body,
            fence: 1,
            handoverRecorded: true,
            origin: 'host'
          })
          await journal.resolveDispatch({
            clientMessageId: envelope.clientOperationId,
            state: 'pending',
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            fence: 1
          })
          const submission = await journal.reads.submission(envelope.clientOperationId)
          return {
            ok: true,
            replayed: false,
            fence: 1,
            cursor: journal.cursor(),
            value: { clientMessageId: envelope.clientOperationId, submission: submission! }
          }
        },
        awaitSendHandedOver: async (sessionId, clientMessageId) => {
          const submission = await sessions
            .get(sessionId)!
            .journal.reads.submission(clientMessageId)
          return submission ? { value: { clientMessageId, submission } } : undefined
        },
        awaitSendSettlement: (sessionId, clientMessageId, signal) => {
          if (sessionId === 'chat-boundary-accept') {
            return new Promise((resolve) => {
              resolveBoundaryWait = resolve
            })
          }
          return settlement.wait(sessionId, clientMessageId, { signal })
        },
        awaitSendDispatched: async () => undefined,
        logger: createStructuredAgentSessionLogger(),
        now
      }

      const preAbortedStarted = await startStructuredAgentSessionContinuation(
        continuationDeps(host, async () => true),
        'chat-pre-aborted',
        {},
        'cont-pre-aborted'
      )
      expect('verdict' in preAbortedStarted).toBe(true)
      if ('verdict' in preAbortedStarted) {
        expect(await preAbortedStarted.verdict(preAborted.signal)).toBeUndefined()
      }

      // 2. Terminal outcome resolved on the same tick as abort is preserved (not discarded as undefined/unknown).
      const boundaryStarted = await startStructuredAgentSessionContinuation(
        continuationDeps(host, async () => true),
        'chat-boundary-accept',
        {},
        'cont-boundary-accept'
      )
      expect('verdict' in boundaryStarted).toBe(true)
      if ('verdict' in boundaryStarted) {
        const boundaryId = clientMessageIds.get('chat-boundary-accept')!
        const pendingBoundary = boundaryStarted.verdict(boundaryController.signal)
        await boundaryJournal.resolveDispatch({
          clientMessageId: boundaryId,
          state: 'accepted',
          providerIdentity: {
            provider: 'claude',
            sessionId: 'prov-chat-boundary-accept',
            uuid: 'boundary-ok'
          },
          fence: 1
        })
        const acceptedSubmission = (await boundaryJournal.reads.submission(boundaryId))!
        resolveBoundaryWait!({
          value: { clientMessageId: boundaryId, submission: acceptedSubmission }
        })
        // Advance past awaitWithSignal resolution so abort lands right before verdict() inspects signal.aborted.
        await Promise.resolve()
        await Promise.resolve()
        boundaryController.abort()
        const boundaryOutcome = await pendingBoundary
        expect(boundaryController.signal.aborted).toBe(true)
        expect(boundaryOutcome).toEqual({
          sessionId: 'chat-boundary-accept',
          outcome: 'continued'
        })
      }

      // 3. Provider accept committed to SQLite right after abort is preserved by settleUnanswered() (no false warning note).
      const lateSqlStarted = await startStructuredAgentSessionContinuation(
        continuationDeps(host, async () => true),
        'chat-late-sql-accept',
        {},
        'cont-late-sql-accept'
      )
      expect('verdict' in lateSqlStarted).toBe(true)
      if ('verdict' in lateSqlStarted) {
        const lateController = new AbortController()
        const waiting = lateSqlStarted.verdict(lateController.signal)
        lateController.abort()
        expect(await waiting).toBeUndefined()

        const lateId = clientMessageIds.get('chat-late-sql-accept')!
        await lateSqlJournal.resolveDispatch({
          clientMessageId: lateId,
          state: 'accepted',
          providerIdentity: {
            provider: 'claude',
            sessionId: 'prov-chat-late-sql-accept',
            uuid: 'late-sql-ok'
          },
          fence: 1
        })
        const lateOutcome = await lateSqlStarted.settleUnanswered()
        expect(lateOutcome).toEqual({
          sessionId: 'chat-late-sql-accept',
          outcome: 'continued'
        })
        const history = await lateSqlJournal.history({ direction: 'tail', limit: 20 })
        const statusTexts = history.result.ok
          ? history.result.page.items.flatMap((item) =>
              item.body.kind === 'status' ? [item.body.text] : []
            )
          : []
        expect(statusTexts).toContain(AGENT_SESSION_RESTART_CONTINUATION_NOTE)
        expect(statusTexts).not.toContain(AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE)
      }

      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
