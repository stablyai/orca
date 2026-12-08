import { describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { insertJournalDomainImportedSubmission } from '../../agent-session-journal/journal-domain-import-submissions'
import {
  messageFixture,
  target
} from '../../agent-session-journal/journal-sql-message.test-fixture'
import { readJournalSqlPoint } from '../../agent-session-journal/journal-sql-point-read'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { continueInterruptedStructuredAgentSessionTurn } from './structured-agent-session-interrupted-continuation'

const TURN = 'turn-1'

/** A chat whose turn Orca's update stopped, then one send after it, as its journal stores them. */
function stoppedChat(after: { rejection?: { kind: string }; queuedMessageId?: string } | 'turn') {
  const fixture = messageFixture()
  fixture.seedItem({
    itemId: TURN,
    revision: 1,
    sequence: 11,
    observedAt: 11,
    body: { kind: 'turn', turnId: 't1', state: 'interrupted', userItemId: 'u1', startedAt: 1 },
    turnScope: { kind: 'thread' }
  })
  fixture.seedItem({
    itemId: 'stop-1',
    revision: 1,
    sequence: 12,
    observedAt: 12,
    body: {
      kind: 'status',
      text: 'Orca restarted to update.',
      tone: 'error',
      orcaStop: { cause: 'update' }
    },
    turnScope: { kind: 'turn', turnItemId: TURN }
  })
  if (after === 'turn') {
    fixture.seedItem({
      itemId: 'turn-2',
      revision: 1,
      sequence: 13,
      observedAt: 13,
      body: { kind: 'turn', turnId: 't2', state: 'completed', userItemId: 'u2', startedAt: 2 },
      turnScope: { kind: 'thread' }
    })
    return fixture
  }
  const body = {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text: 'Continue where you left off.' }]
  }
  const submission: AgentJournalSubmission = {
    clientMessageId: 'continue-1',
    fence: 1,
    payloadFingerprint: 'continue',
    dispatchState: 'rejected',
    providerItemId: null,
    reason: 'Claude stopped before it finished starting.',
    ...(after.rejection ? { rejection: after.rejection } : {}),
    ...(after.queuedMessageId
      ? { queuedMessageId: after.queuedMessageId, keptAsQueuedMessageId: after.queuedMessageId }
      : {}),
    submittedAt: 13,
    resolvedAt: 14,
    submittedSequence: 13
  }
  fixture.seedItem({
    itemId: agentJournalSubmissionKey('continue-1'),
    revision: 0,
    sequence: 13,
    observedAt: 13,
    body,
    turnScope: { kind: 'thread' }
  })
  insertJournalDomainImportedSubmission(fixture.db, target, {
    submission,
    sequence: 13,
    index: 0,
    ordinal: 1,
    candidate: true,
    admittedPersonal: true,
    echoObserved: false,
    admission: {
      body,
      providerHandle: null,
      fence: 1,
      scope: null,
      familyId: null,
      origin: 'host',
      sourceKind: 'user',
      options: null
    },
    handover: null,
    handoverPlace: null,
    carries: [],
    rejection: null,
    presentationMember: false,
    normalizedHandOff: false,
    ended: false
  })
  return fixture
}

/** Continue on the stopped turn, through the host's real admission and its real SQL cut read. */
async function continueStopped(db: ReturnType<typeof messageFixture>['db']) {
  const orcaStopCut = async () => {
    const read = readJournalSqlPoint(db, {
      sessionId: target.sessionId,
      operation: { kind: 'orca-stop-cut' }
    })
    return read.kind === 'orca-stop-cut' ? read.cut : null
  }
  const cut = await orcaStopCut()
  let dispatched = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Continue admission reads only the journal's cut.
  const journal = { reads: { orcaStopCut } } as unknown as SqlAgentSessionJournal
  const outcome = await continueInterruptedStructuredAgentSessionTurn(
    {
      sessions: new Map([[target.sessionId, { journal }]]),
      conversationFence: () => 1,
      send: async ({ beforeRun }) => {
        await beforeRun?.()
        dispatched = true
        return {
          ok: false,
          refusal: { code: 'agent_session_operation_invalid', message: 'dispatched' }
        } as const
      },
      awaitSendSettlement: async () => undefined,
      awaitSendHandedOver: async () => undefined,
      awaitSendDispatched: async () => undefined,
      logger: { warn: () => {}, error: () => {} },
      now: () => 100
    },
    { sessionId: target.sessionId, turnItemId: TURN, offer: null, nonce: 'n' }
  )
  return { cut, outcome: outcome.outcome, dispatched }
}

describe('Continue after its Command setting refused the earlier Continue', () => {
  it('keeps the stopped turn to continue, so the next Continue is sent', async () => {
    const { db } = stoppedChat({ rejection: { kind: 'agentCommandNotRunnable' } })
    const result = await continueStopped(db)
    expect(result.cut).toEqual({ turnItemId: TURN, cause: 'update' })
    expect(result).toMatchObject({ outcome: 'refused', dispatched: true })
  })

  it('still lets a send its queued card took back keep the cut', async () => {
    const { db } = stoppedChat({ queuedMessageId: 'card-1' })
    expect((await continueStopped(db)).cut).toEqual({ turnItemId: TURN, cause: 'update' })
  })

  it('treats any other refused send, or a real later turn, as the newer request', async () => {
    for (const after of [{ rejection: { kind: 'providerStartFailed' } }, 'turn'] as const) {
      const result = await continueStopped(stoppedChat(after).db)
      expect(result).toMatchObject({ cut: null, outcome: 'superseded', dispatched: false })
    }
  })
})
