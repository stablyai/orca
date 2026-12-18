import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalSubmission
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  AGENT_SESSION_RESTART_CONTINUATION_NOTE,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE
} from '../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import {
  closeTestAgentSessionRecordStores,
  openTestAgentSessionDatabase
} from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { StructuredAgentSessionSendSettlement } from '../delivery/structured-agent-session-send-settlement'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { settledVerdict } from './structured-agent-session-continuation-verdict'
import {
  continuationDeps,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost
} from './structured-agent-session-restart-continuation'

const BASE_TIME = 1_800_000_000_000
const WORKSPACE_ID = 'workspace-restart-races'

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

async function createJournalPool(prefix: string) {
  const root = await mkdtemp(join(tmpdir(), prefix))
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
  return { openChat, now }
}

describe('restart continuation abort and settlement race invariants', () => {
  it('avoids unhandled rejections on an already-aborted signal and preserves terminal outcomes at the deadline boundary', async () => {
    const { openChat, now } = await createJournalPool('orca-restart-race-')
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
      const preAborted = new AbortController()
      preAborted.abort()
      const awaitSettlementSpy = vi.fn(
        async (sessionId: string, clientMessageId: string, signal?: AbortSignal) => {
          const res = await settlement.wait(sessionId, clientMessageId, { signal })
          return res?.value && 'submission' in res.value ? res.value.submission : undefined
        }
      )
      const shortCircuited = await settledVerdict(
        { awaitSettlement: awaitSettlementSpy, awaitDispatched: async () => undefined },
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

  it('re-reads durable terminal accepted/rejected writes committed between settleUnanswered read and unknown dispatch', async () => {
    const { openChat, now } = await createJournalPool('orca-restart-mid-settle-')
    for (const [sessionId, commitKind] of [
      ['chat-mid-settle-accept', 'accepted'],
      ['chat-mid-settle-reject', 'rejected'],
      ['chat-mid-settle-quit', 'quit']
    ] as const) {
      const journal = await openChat(sessionId)
      let racedOnce = false
      const originalResolve = journal.resolveDispatch.bind(journal)
      vi.spyOn(journal, 'resolveDispatch').mockImplementation(async (input, receipt) => {
        if (!racedOnce && input.state === 'unknown') {
          racedOnce = true
          await originalResolve(
            commitKind === 'accepted'
              ? {
                  clientMessageId: input.clientMessageId,
                  state: 'accepted',
                  providerIdentity: {
                    provider: 'claude',
                    sessionId: `prov-${sessionId}`,
                    uuid: 'raced-ok'
                  },
                  fence: input.fence
                }
              : {
                  clientMessageId: input.clientMessageId,
                  state: 'rejected',
                  ...agentSessionFailureWords(agentSessionFailureFact('writeFailed'), {
                    surface: 'rejection'
                  }),
                  fence: input.fence
                }
          )
        }
        return originalResolve(input, receipt)
      })
      const singleHost: Omit<StructuredAgentSessionContinuationHost, 'stillResumable'> = {
        sessions: new Map([[sessionId, { journal }]]),
        conversationFence: () => 1,
        send: async ({ envelope, body }) => {
          await journal.appendSubmission({
            clientMessageId: envelope.clientOperationId,
            payloadFingerprint: envelope.payloadFingerprint,
            body,
            fence: 1,
            handoverRecorded: true,
            origin: 'host'
          })
          await originalResolve({
            clientMessageId: envelope.clientOperationId,
            state: 'pending',
            turnScope: AGENT_JOURNAL_THREAD_SCOPE,
            fence: 1
          })
          const sub = await journal.reads.submission(envelope.clientOperationId)
          return {
            ok: true,
            replayed: false,
            fence: 1,
            cursor: journal.cursor(),
            value: { clientMessageId: envelope.clientOperationId, submission: sub! }
          }
        },
        awaitSendHandedOver: async (_sid, id) => {
          const sub = await journal.reads.submission(id)
          return sub ? { value: { clientMessageId: id, submission: sub } } : undefined
        },
        awaitSendSettlement: async () => undefined,
        awaitSendDispatched: async () => undefined,
        logger: createStructuredAgentSessionLogger(),
        now
      }
      const started = await startStructuredAgentSessionContinuation(
        continuationDeps(singleHost, async () => true),
        sessionId,
        {},
        `cont-${sessionId}`
      )
      expect('verdict' in started).toBe(true)
      if ('verdict' in started) {
        const quit = new AbortController()
        const read = journal.reads.submission.bind(journal.reads)
        vi.spyOn(journal.reads, 'submission').mockImplementation(async (id) => {
          const submission = await read(id)
          return (commitKind === 'quit' && quit.abort(), submission)
        })
        const outcome = await started.settleUnanswered(quit.signal)
        const expected = { accepted: 'continued', rejected: 'refused', quit: undefined }
        expect([outcome?.outcome, racedOnce]).toEqual([expected[commitKind], commitKind !== 'quit'])
        const history = await journal.history({ direction: 'tail', limit: 20 })
        const texts = history.result.ok
          ? history.result.page.items.flatMap((item) =>
              item.body.kind === 'status' ? [item.body.text] : []
            )
          : []
        expect(texts).not.toContain(AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE)
        if (commitKind === 'accepted') {
          expect(texts).toContain(AGENT_SESSION_RESTART_CONTINUATION_NOTE)
        }
      }
    }
  })

  it('preserves an accepted verdict on the final zero-budget check even when an async journal read finishes after 0ms in an uncapped pool', async () => {
    vi.useFakeTimers()
    try {
      let resolveSubmission: ((submission: AgentJournalSubmission) => void) | undefined
      const settlement = new StructuredAgentSessionSendSettlement(() => ({
        submission: () =>
          new Promise<AgentJournalSubmission>((resolve) => {
            resolveSubmission = resolve
          }),
        cursor: async () => ({ epoch: 'e', sequence: 1 }),
        activeTurnId: () => null
      }))
      openSettlements.push(settlement)

      let calls = 0
      const pending = settledVerdict(
        {
          awaitSettlement: async (sessionId, clientMessageId, signal, budgetMs) => {
            calls += 1
            if (calls === 1) {
              return undefined
            }
            const res = await settlement.wait(sessionId, clientMessageId, { signal, budgetMs })
            return res?.value && 'submission' in res.value ? res.value.submission : undefined
          },
          awaitDispatched: async () => undefined
        },
        'chat-final-zero-budget',
        'msg-final-zero-budget',
        { dispatchState: 'pending' },
        undefined,
        25
      )

      // Advance past the 25ms budget so the final budgetMs=0 check starts, then advance past 0ms before the async read finishes.
      await vi.advanceTimersByTimeAsync(25)
      expect(calls).toBe(2)
      expect(resolveSubmission).toBeDefined()
      await vi.advanceTimersByTimeAsync(5)

      resolveSubmission!({
        clientMessageId: 'msg-final-zero-budget',
        fence: 1,
        payloadFingerprint: 'fp',
        dispatchState: 'accepted',
        providerItemId: 'prov-msg-1',
        reason: null,
        submittedAt: BASE_TIME,
        resolvedAt: BASE_TIME
      })

      expect(await pending).toEqual({
        sessionId: 'chat-final-zero-budget',
        outcome: 'continued'
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
