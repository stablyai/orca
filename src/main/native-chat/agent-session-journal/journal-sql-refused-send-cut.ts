// A send its agent never took because the agent could not start.
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentFallbackFailureTrigger } from '#shared/agent-session/failures/agent-fallback-failure-trigger'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSubmissionNeverHandedOver } from '#shared/agent-session/requests/agent-did-not-start'
import type { JournalSqlStatusContext } from './status/journal-sql-status-context'
import { readJournalSqlRequestStatus } from './status/journal-sql-status-requests'
import type { HostUnresponsiveCut } from './journal-sql-unresponsive-cut'
import { inputPickedByPerson } from './journal-sql-turn-picked-by-person'
import { answersUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-continue-tag'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import { readJournalDomainSubmissionBody } from './submissions/journal-domain-submission-records'
import { unsentSendIsOwnersWork } from './queued-messages/journal-unsent-send-hold'

/** The chat's latest request, when it is this refused send, never handed to its agent, refused because
 *  the agent could not start, and nothing was sent after it but this cut's own moves. A sign-in
 *  refusal or any other refusal is not one. */
export function readJournalSqlRefusedSendCut(
  state: JournalSqlStatusContext,
  clientMessageId: string
): HostUnresponsiveCut | null {
  const itemId = agentJournalSubmissionKey(clientMessageId)
  const latest = readJournalSqlRequestStatus(state).latestRequest
  if (latest?.kind !== 'refused-send' || latest.id !== itemId) {
    return null
  }
  const submission = state.statusInputs().find((entry) => entry.clientMessageId === clientMessageId)
  if (!submission || !agentSubmissionNeverHandedOver(submission)) {
    return null
  }
  const trigger = agentFallbackFailureTrigger(
    readAgentSessionFailureFact(submission.rejection)?.kind
  )
  if (trigger !== 'start-failed') {
    return null
  }
  if (sentAfter(state, clientMessageId, itemId)) {
    return null
  }
  const carry = refusedCarry(state, submission, itemId)
  if (carry === null) {
    return null
  }
  const picked = inputPickedByPerson(state.inputForItem(itemId))
  return {
    turnItemId: itemId,
    chain: 0,
    unresponsive: trigger,
    refusedSend: clientMessageId,
    ...(carry ? { refusedCarry: carry } : {}),
    ...(picked ? { explicitPick: true as const } : {}),
    fence: submission.fence,
    turnEndedAt: submission.resolvedAt ?? submission.submittedAt
  }
}

/** Whether any send, pending or taken, came after the refused one, other than a move of its cut. */
function sentAfter(
  state: JournalSqlStatusContext,
  clientMessageId: string,
  itemId: string
): boolean {
  const { scope } = state
  const rows = scope.db
    .prepare(
      `SELECT message_id FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1
      AND ordinal>(SELECT ordinal FROM journal_submission_attempts
        WHERE session_id=? AND epoch=? AND message_id=? AND current=1)`
    )
    .all(...scope.prefix, ...scope.prefix, clientMessageId)
  return rows.some(
    (row) => !answersUsageLimitCut(String(scope.examined(row).message_id), { turnItemId: itemId })
  )
}

/** What the move hands the next agent of the refused send: its returned card, which the move's
 *  admission settles, or a person's message that kept no card. Undefined for a send something else
 *  sends again (mail); null when a person's send cannot be carried. */
function refusedCarry(
  state: JournalSqlStatusContext,
  submission: ReturnType<JournalSqlStatusContext['statusInputs']>[number],
  itemId: string
): HostUnresponsiveCut['refusedCarry'] | null | undefined {
  const target = { sessionId: state.scope.sessionId, epoch: state.scope.epoch }
  const cardId = submission.keptAsQueuedMessageId ?? submission.clientMessageId
  const row = journalDomainQueueRow(state.scope.db, target, cardId)
  if (row?.card.state === 'returned') {
    const { card } = row
    return {
      blocks: card.body.blocks,
      card: { messageId: card.messageId, fingerprint: card.fingerprint }
    }
  }
  // A move of this cut took the card: its blocks go again with any later move.
  if (row?.card.consumedAs && answersUsageLimitCut(row.card.consumedAs, { turnItemId: itemId })) {
    return { blocks: row.card.body.blocks }
  }
  const body = readJournalDomainSubmissionBody(state.scope.db, target, submission.clientMessageId)
  if (!body || !unsentSendIsOwnersWork(submission.source?.kind, submission.origin, body)) {
    return undefined
  }
  return body.command || row ? null : { blocks: body.blocks }
}
