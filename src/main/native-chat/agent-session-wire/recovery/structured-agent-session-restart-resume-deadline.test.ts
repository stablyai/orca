import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { claudeProviderHandle } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { openTestAgentSessionDatabase } from '../../../runtime/agent-session/records/agent-session-record-store-test-harness'
import { SqlAgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import { createStructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import {
  continuationDeps,
  RESTART_CONTINUATION_UNANSWERED,
  startStructuredAgentSessionContinuation,
  type StructuredAgentSessionContinuationHost
} from './structured-agent-session-restart-continuation'
import {
  BASE_TIME,
  WORKSPACE_ID,
  roots,
  openJournals
} from './structured-agent-session-restart-seed.test-fixture'
import { createRestartHarness } from './structured-agent-session-restart-harness.test-fixture'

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
})
