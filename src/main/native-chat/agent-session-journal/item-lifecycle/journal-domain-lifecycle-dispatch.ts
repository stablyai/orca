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
  cameBackQueuePosition,
  insertJournalDomainQueueRow,
  journalDomainQueueRow
} from '../journal-domain-queue-rows'
import { isQueuedAgentJournalSubmission } from '#shared/agent-session/requests/agent-session-queued-submission'
import { agentSessionSendBodyFingerprint } from '#shared/agent-session/requests/structured-agent-session-send-mutation'
import { appendJournalSqlEvent } from '../maintenance/journal-sql-event-tail'
import { unsentSendIsOwnersWork } from '../queued-messages/journal-unsent-send-hold'

/** A live rejection can race a Stop or write. Only the journal can prove the send is still queued. */
function keepRejectedSend(
  attempt: JournalDomainSubmissionAttempt,
  dispatch: Extract<ResolveDispatchInput, { state: 'rejected' }>,
  { keepFailedStart: failedStart = false, returnCard }: JournalLifecycleBatchInput
): boolean {
  if (returnCard) {
    return attempt.admittedPersonal && attempt.submission.dispatchState === 'pending'
  }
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
  for (let dispatch of dispatches) {
    if (dispatch.state === 'rejected' && dispatch.rejection?.kind !== 'cancelled') {
      const attempt = readJournalDomainSubmissionAttempt(db, target, dispatch.clientMessageId)
      const keep = attempt && keepRejectedSend(attempt, dispatch, input)
      if (
        keep &&
        input.returnCard &&
        attempt.submission.queuedMessageId &&
        !attempt.admission.batchMessageIds
      ) {
        dispatch = { ...dispatch, keptAsQueuedMessageId: attempt.submission.queuedMessageId }
      }
      const body =
        keep && attempt.admission.familyId === null
          ? readJournalDomainSubmissionBody(db, target, dispatch.clientMessageId)
          : null
      if (
        attempt &&
        body?.kind === 'message' &&
        unsentSendIsOwnersWork(attempt.admission.sourceKind, attempt.admission.origin, body) &&
        !body.command &&
        !journalDomainQueueRow(db, target, dispatch.clientMessageId)
      ) {
        const handle = attempt.admission.providerHandle
        const handleAgent = handle
          ? handle.kind === 'opaque'
            ? handle.agent
            : handle.kind
          : undefined
        const acceptedSequence = attempt.submission.acceptedSequence ?? 0
        const card = {
          messageId: dispatch.clientMessageId,
          body,
          position: cameBackQueuePosition(db, target, acceptedSequence),
          fingerprint: agentSessionSendBodyFingerprint(target.sessionId, body),
          state: 'returned' as const,
          holdReason: null,
          returnedReason: dispatch.reason,
          returnedRejection: dispatch.rejection,
          consumedAs: null,
          queuedAt: { epoch: target.epoch, sequence: acceptedSequence },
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
            : {}),
          ...(attempt.admission.expectedConversationToken !== undefined
            ? { expectedConversationToken: attempt.admission.expectedConversationToken }
            : {})
        }
        insertJournalDomainQueueRow(db, target, card)
        const sequence = result.cursor.sequence + 1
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
        dispatch = { ...dispatch, keptAsQueuedMessageId: dispatch.clientMessageId }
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
