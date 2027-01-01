import type Database from '../../../sqlite/sync-database'
import type { JournalLifecycleBatchInput, ResolveDispatchInput } from '../journal-store-contracts'
import type { JournalDomainLifecycleCommit } from './journal-domain-lifecycle'
import { applyJournalDomainDispatch } from '../dispatch/journal-domain-dispatch'
import {
  type JournalDomainSubmissionAttempt,
  readJournalDomainSubmissionAttempt,
  readJournalDomainSubmissionBody
} from '../submissions/journal-domain-submission-records'
import {
  insertJournalDomainQueueRow,
  journalDomainQueueRow,
  replaceJournalDomainQueueRow
} from '../journal-domain-queue-rows'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { appendJournalSqlEvent } from '../maintenance/journal-sql-event-tail'
import { writeJournalDomainQueueReopenMark } from '../queued-messages/journal-domain-queue-reopen-mark'
import {
  queuedByPersonInOrca,
  type QueuedMessageRow
} from '../queued-messages/queued-message-table'
import { unsentSendIsOwnersWork } from '../queued-messages/journal-unsent-send-hold'

/** A live rejection can race a Stop or write. Only the journal can prove the send is still queued. */
function keepRejectedSend(
  attempt: JournalDomainSubmissionAttempt,
  dispatch: RejectedDispatch,
  failedStart = false
): boolean {
  const queued = isQueuedAgentJournalSubmission(attempt.submission)
  if (attempt.admittedPersonal && queued) {
    return true
  }
  // Preserve existing start recovery and unattended write failures.
  if (dispatch.rejection?.kind === 'writeFailed') {
    return queued && (failedStart || dispatch.rejection.neverReachedAgent === true)
  }
  return failedStart
}

type RejectedDispatch = Extract<ResolveDispatchInput, { state: 'rejected' }>

function returnedState(dispatch: Pick<RejectedDispatch, 'reason' | 'rejection'>) {
  return {
    state: 'returned' as const,
    holdReason: null,
    returnedReason: dispatch.reason,
    returnedRejection: dispatch.rejection
  }
}

/** A retry spends one press. Settle its own row before the ordinary queue can claim it again. */
export function returnRejectedRetry(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  attempt: JournalDomainSubmissionAttempt,
  refusal: Pick<RejectedDispatch, 'reason' | 'rejection'>
): QueuedMessageRow | null {
  const { admission, submission } = attempt
  if (
    admission.familyId === null ||
    admission.batchMessageIds ||
    !isQueuedAgentJournalSubmission(submission)
  ) {
    return null
  }
  const prior = journalDomainQueueRow(db, target, admission.familyId)
  if (
    prior?.card.state !== 'dispatched' ||
    prior.card.consumedAs !== submission.clientMessageId ||
    !queuedByPersonInOrca(prior.card) ||
    prior.card.body.command ||
    (admission.origin === 'host' && prior.card.deliveryMode === 'steer')
  ) {
    return null
  }
  const card = { ...prior.card, ...returnedState(refusal) }
  replaceJournalDomainQueueRow(db, target, prior, card)
  return card
}

function returnRejectedCard(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  dispatch: RejectedDispatch,
  position: number,
  failedStart = false
): QueuedMessageRow | null {
  const attempt = readJournalDomainSubmissionAttempt(db, target, dispatch.clientMessageId)
  if (!attempt || !keepRejectedSend(attempt, dispatch, failedStart)) {
    return null
  }
  if (attempt.admission.familyId !== null) {
    return returnRejectedRetry(db, target, attempt, dispatch)
  }
  const body = readJournalDomainSubmissionBody(db, target, dispatch.clientMessageId)
  if (
    journalDomainQueueRow(db, target, dispatch.clientMessageId) ||
    body?.kind !== 'message' ||
    body.command ||
    !unsentSendIsOwnersWork(attempt.admission.sourceKind, attempt.admission.origin, body)
  ) {
    return null
  }
  const handle = attempt.admission.providerHandle
  const handleAgent = handle ? (handle.kind === 'opaque' ? handle.agent : handle.kind) : undefined
  const card = {
    messageId: dispatch.clientMessageId,
    body,
    position,
    fingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
    ...returnedState(dispatch),
    consumedAs: null,
    queuedAt: { epoch: target.epoch, sequence: attempt.submission.acceptedSequence ?? 0 },
    deliveryMode: 'queue' as const,
    unattended: !attempt.admittedPersonal,
    ...(!(
      attempt.submission.targetSelection?.options &&
      Object.keys(attempt.submission.targetSelection.options).length > 0
    ) && attempt.admission.options
      ? {
          options: attempt.admission.options,
          ...(handleAgent ? { optionsAgent: handleAgent } : {})
        }
      : {}),
    ...(attempt.submission.targetSelection
      ? { targetSelection: attempt.submission.targetSelection }
      : {})
  }
  insertJournalDomainQueueRow(db, target, card)
  return card
}

export function applyJournalDomainLifecycleDispatches(
  db: Database.Database,
  target: { sessionId: string; epoch: string },
  input: JournalLifecycleBatchInput,
  savedAt: number,
  result: JournalDomainLifecycleCommit
): boolean {
  const dispatches = input.rejectsQueued
    ? db
        .prepare(`SELECT payload_json FROM journal_submission_attempts WHERE session_id=? AND epoch=? AND current=1
      AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0)) ORDER BY ordinal`)
        .all(target.sessionId, target.epoch)
        .map((row) => JSON.parse(String(row.payload_json)))
        .filter(isQueuedAgentJournalSubmission)
        .map((send) => ({
          clientMessageId: send.clientMessageId,
          fence: input.fence,
          state: 'rejected' as const,
          ...input.rejectsQueued!,
          recovered: true as const
        }))
    : [...(input.dispatches ?? [])]
  if (input.rejectsQueued && dispatches.length === 0) {
    return false
  }
  if (input.rejectsQueued && input.mutations.length === 0) {
    throw new Error('journal_lifecycle_batch_mutation_bound_exceeded')
  }
  let position =
    Math.min(
      0,
      Number(
        db
          .prepare(
            `SELECT MIN(position) AS position FROM journal_queue_cards WHERE session_id=? AND epoch=?`
          )
          .get(target.sessionId, target.epoch)?.position ?? 0
      )
    ) - dispatches.length
  for (let dispatch of dispatches) {
    if (dispatch.state === 'rejected' && dispatch.rejection?.kind !== 'cancelled') {
      const card = returnRejectedCard(db, target, dispatch, position, input.keepFailedStart)
      if (card) {
        const sequence = result.cursor.sequence + 1
        // The same personal hold as a lost conversation: only Resume or a person's send lifts it.
        if (
          queuedByPersonInOrca(card) &&
          db
            .prepare(`SELECT 1 FROM journal_queue_cards INDEXED BY journal_queue_order
              WHERE session_id=? AND epoch=? AND state IN ('waiting','returned') AND state='waiting'
              AND position>? LIMIT 1`)
            .get(target.sessionId, target.epoch, card.position)
        ) {
          writeJournalDomainQueueReopenMark(db, target, sequence, sequence, 'lost-conversation')
        }
        appendJournalSqlEvent(
          db,
          target,
          sequence,
          savedAt,
          { items: [], submissions: [], cards: [card.messageId] },
          { fence: input.fence, observedAt: savedAt }
        )
        result.cursor = { ...result.cursor, sequence }
        result.cards.push(card)
        result.inputChanged = true
        result.coordinates.push({ kind: 'queue', epoch: target.epoch, seq: sequence })
        if (card.consumedAs === null) {
          position++
          dispatch = { ...dispatch, keptAsQueuedMessageId: card.messageId }
        }
      }
    }
    const commit = applyJournalDomainDispatch(
      db,
      target,
      { kind: 'dispatch', input: dispatch },
      savedAt
    )
    result.cursor = { ...result.cursor, sequence: commit.cursor.sequence }
    result.items.push(...commit.items)
    result.receipts.push(...commit.receipts)
    result.cards.push(...commit.cards)
    result.removedItemIds.push(...commit.removedItemIds)
    result.inputChanged ||= commit.inputChanged
    if (commit.promptDispatches?.length) {
      result.promptDispatches ??= []
      result.promptDispatches.push(...commit.promptDispatches)
    }
    result.acceptedInputs = commit.acceptedInputs ?? result.acceptedInputs
    result.coordinates.push(
      ...commit.coordinates.map((position) => ({
        kind: position.kind === 'queue-reopen' ? ('tombstone' as const) : position.kind,
        epoch: target.epoch,
        seq: position.cursor.sequence
      }))
    )
  }
  return true
}
