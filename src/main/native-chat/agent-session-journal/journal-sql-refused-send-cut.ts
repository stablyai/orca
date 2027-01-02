// A send its agent never took because the agent could not start.
import { readAgentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
import { agentFallbackFailureTrigger } from '#shared/agent-session/failures/agent-fallback-failure-trigger'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { agentSubmissionNeverHandedOver } from '#shared/agent-session/requests/agent-did-not-start'
import type {
  AgentJournalMessageItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { JournalSqlStatusContext } from './status/journal-sql-status-context'
import { readJournalSqlRequestStatus } from './status/journal-sql-status-requests'
import type { HostUnresponsiveCut } from './journal-sql-unresponsive-cut'
import { inputPickedByPerson } from './journal-sql-turn-picked-by-person'
import { answersUsageLimitCut } from '../agent-session-wire/recovery/structured-agent-session-usage-limit-continue-tag'
import { journalDomainQueueRow } from './journal-domain-queue-rows'
import { readJournalDomainSubmissionBody } from './submissions/journal-domain-submission-records'
import { carriedMessageAskers } from './queued-messages/carried-message-askers'
import { unsentSendIsOwnersWork } from './queued-messages/journal-unsent-send-hold'

/** Failed sends read back from a refused move: only its cut's own refused moves come between them. */
const MOVED_SEND_LOOKBACK = 16

/** The chat's latest request, when it is this refused send, never handed to its agent, refused because
 *  the agent or its model could not start, and nothing was sent after it but this cut's own moves. */
export function readJournalSqlRefusedSendCut(
  state: JournalSqlStatusContext,
  clientMessageId: string
): HostUnresponsiveCut | null {
  const itemId = agentJournalSubmissionKey(clientMessageId)
  // A move of this cut its agent never took leaves the refused send the latest one.
  const failedMove = (send: AgentJournalSubmission) =>
    answersUsageLimitCut(send.clientMessageId, { turnItemId: itemId }) &&
    agentSubmissionNeverHandedOver(send)
  const latest = readJournalSqlRequestStatus(state, undefined, false, failedMove).latestRequest
  if (latest?.kind !== 'refused-send' || latest.id !== itemId) {
    return null
  }
  const submission = state.inputForItem(itemId)
  if (!submission || !agentSubmissionNeverHandedOver(submission)) {
    return null
  }
  const failure = readAgentSessionFailureFact(submission.rejection)
  const trigger = agentFallbackFailureTrigger(failure?.kind)
  const gone = failure?.kind === 'modelUnavailable' && failure.modelConfirmedGone
  if (trigger !== 'start-failed' && trigger !== 'sign-in' && !gone) {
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
    unresponsive: 'start-failed',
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

/** The refused send this one moved the chat for, when it is such a move. */
function movedSend(
  state: JournalSqlStatusContext,
  move: AgentJournalSubmission
): AgentJournalSubmission | undefined {
  const { scope } = state
  const rows = scope.db
    .prepare(
      `SELECT message_id FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1
      AND request_failure=1 AND ordinal<(SELECT ordinal FROM journal_submission_attempts
        WHERE session_id=? AND epoch=? AND message_id=? AND current=1)
      ORDER BY ordinal DESC LIMIT ${MOVED_SEND_LOOKBACK}`
    )
    .all(...scope.prefix, ...scope.prefix, move.clientMessageId)
  const turnItemId = rows
    .map((row) => agentJournalSubmissionKey(String(scope.examined(row).message_id)))
    .find((id) => answersUsageLimitCut(move.clientMessageId, { turnItemId: id }))
  return turnItemId === undefined ? undefined : state.inputForItem(turnItemId)
}

/** What the move hands the next agent of the refused send: its returned card, which the move's
 *  admission settles, or a person's message that kept no card. Undefined for a send something else
 *  sends again (mail); null when a person's send cannot be carried. */
function refusedCarry(
  state: JournalSqlStatusContext,
  submission: AgentJournalSubmission,
  itemId: string
): HostUnresponsiveCut['refusedCarry'] | null | undefined {
  // A move whose agent could not start either still owes the message it carried.
  const moved = movedSend(state, submission)
  if (moved) {
    return refusedCarry(state, moved, agentJournalSubmissionKey(moved.clientMessageId))
  }
  const carryOf = (body: AgentJournalMessageItem) => {
    const askers = carriedMessageAskers([body])
    return {
      blocks: body.blocks,
      ...(body.quoted?.length ? { quoted: body.quoted } : {}),
      ...(askers.length > 0 ? { askers } : {})
    }
  }
  const target = { sessionId: state.scope.sessionId, epoch: state.scope.epoch }
  const cardId = submission.keptAsQueuedMessageId ?? submission.clientMessageId
  const row = journalDomainQueueRow(state.scope.db, target, cardId)
  if (row?.card.state === 'returned') {
    const { card } = row
    return {
      ...carryOf(card.body),
      card: { messageId: card.messageId, fingerprint: card.fingerprint }
    }
  }
  // A move of this cut took the card: its blocks go again with any later move.
  if (row?.card.consumedAs && answersUsageLimitCut(row.card.consumedAs, { turnItemId: itemId })) {
    return carryOf(row.card.body)
  }
  const body = readJournalDomainSubmissionBody(state.scope.db, target, submission.clientMessageId)
  if (!body || !unsentSendIsOwnersWork(submission.source?.kind, submission.origin, body)) {
    return undefined
  }
  return body.command || row ? null : carryOf(body)
}
