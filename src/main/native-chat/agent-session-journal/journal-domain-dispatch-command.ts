import type Database from '../../sqlite/sync-database'
import {
  agentSessionSendCarriesStoppedHistory,
  agentSessionSendDeliversStoppedHistory,
  agentSessionStoppedHistoryOwed,
  selectStoppedHistory
} from '../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { JournalDomainDispatchOperation } from './journal-domain-dispatch'
import type { JournalWriterOperation } from './journal-writer-command'
import type { ResolveDispatchInput } from './journal-store-contracts'
import type { JournalDomainSubmissionTarget } from './journal-domain-submission-records'
import {
  readJournalDomainSubmissionAttempt,
  readJournalDomainSubmissionBody
} from './journal-domain-submission-records'
import { journalDispatchRowApplies } from './projection/journal-dispatch-settlement'
import { applyJournalDomainDispatch } from './journal-domain-dispatch'
import { keepRejectedSendAsReturnedCard } from './journal-domain-kept-rejected-send'
import { journalDomainStoppedHistoryInputs } from './journal-domain-stopped-inputs'
import { journalDomainSubmission } from './journal-domain-status-inputs'
import { JournalSqlScope } from './journal-sql-scope'
import { JournalSqlStatusContext } from './journal-sql-status-context'
import { closePausedJournalConnectorReplies } from './connector-replies/journal-connector-replies'

/** Claim stopped text with its carrier's pending handover, before any provider write. */
export function applyJournalDomainDispatchCommand(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  operation: JournalDomainDispatchOperation | Extract<JournalWriterOperation, { kind: 'handover' }>,
  savedAt: number
) {
  if (operation.kind !== 'handover') {
    return operation.kind === 'dispatch' && pausedAfterSignInChange(operation.input)
      ? applyPausedDispatch(db, target, operation, operation.input, savedAt)
      : applyJournalDomainDispatch(db, target, operation, savedAt)
  }
  const { input } = operation
  const scope = new JournalSqlScope(db, target.sessionId, target.epoch)
  const submission = journalDomainSubmission(scope, input.clientMessageId)
  const canCarry =
    input.turnScope.kind === 'thread' &&
    submission &&
    agentSessionSendDeliversStoppedHistory(submission, input.body) &&
    agentSessionSendCarriesStoppedHistory(input.body)
  const floor = canCarry ? new JournalSqlStatusContext(scope).contextFloor() : 0
  const carried = canCarry
    ? selectStoppedHistory(
        agentSessionStoppedHistoryOwed({
          submissions: journalDomainStoppedHistoryInputs(scope, input.clientMessageId, floor),
          carried: new Map(),
          clearSequence: floor,
          body: (id) => readJournalDomainSubmissionBody(db, target, id)
        }),
        input.body
      )
    : null
  const result = applyJournalDomainDispatch(
    db,
    target,
    {
      kind: 'dispatch',
      input: {
        clientMessageId: input.clientMessageId,
        state: 'pending',
        fence: input.fence,
        turnScope: input.turnScope,
        carries: carried?.covers ?? []
      }
    },
    savedAt
  )
  return { ...result, value: carried }
}

type RejectedDispatchInput = Extract<ResolveDispatchInput, { state: 'rejected' }>

/** Only a send paused after the agent's sign-in changed is kept here; every other live rejection
 *  keeps today's behavior. */
function pausedAfterSignInChange(input: ResolveDispatchInput): input is RejectedDispatchInput {
  return (
    input.state === 'rejected' &&
    input.rejection?.kind === 'selectionUnavailableAfterSignInChange' &&
    input.keptAsQueuedMessageId === undefined
  )
}

/** The paused person's message waits as a returned card for an explicit Send, as a failed start's does. */
function applyPausedDispatch(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  operation: Extract<JournalDomainDispatchOperation, { kind: 'dispatch' }>,
  input: RejectedDispatchInput,
  savedAt: number
) {
  const head = db
    .prepare('SELECT last_sequence FROM journal_chat_state WHERE session_id=? AND epoch=?')
    .get(target.sessionId, target.epoch)
  const first = db
    .prepare(
      'SELECT MIN(position) AS position FROM journal_queue_cards WHERE session_id=? AND epoch=?'
    )
    .get(target.sessionId, target.epoch)
  // A dispatch that already settled keeps what it settled as; only a live one gains the card. A
  // batch's own cards come back through its settlement, so it gains none of its own.
  const attempt = readJournalDomainSubmissionAttempt(db, target, input.clientMessageId)
  const settling =
    journalDispatchRowApplies(attempt?.submission) && !attempt?.admission.batchMessageIds?.length
  const kept =
    head && settling
      ? keepRejectedSendAsReturnedCard(
          db,
          target,
          input,
          {
            position: Math.min(0, Number(first?.position ?? 0)) - 1,
            cursorSequence: Number(head.last_sequence),
            fence: input.fence,
            savedAt
          },
          'paused'
        )
      : null
  if (!kept) {
    const result = applyJournalDomainDispatch(db, target, operation, savedAt)
    if (settling) {
      closePausedReplies(db, target, input.clientMessageId, result.cards, savedAt)
    }
    return result
  }
  const result = applyJournalDomainDispatch(
    db,
    target,
    { ...operation, input: { ...input, keptAsQueuedMessageId: input.clientMessageId } },
    savedAt
  )
  closePausedReplies(db, target, input.clientMessageId, result.cards, savedAt)
  return {
    ...result,
    cards: [kept.card, ...result.cards],
    inputChanged: true,
    keptCardSequence: kept.sequence
  }
}

/** The requests the paused send carried, its consumed cards' and the cut it continued close
 *  not_found now: no run of the send or its card will answer them (P1-R6). */
function closePausedReplies(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  messageId: string,
  cards: readonly { messageId: string }[],
  savedAt: number
): void {
  closePausedJournalConnectorReplies(
    db,
    target,
    [messageId, ...cards.map((card) => card.messageId).filter((id) => id !== messageId)],
    readJournalDomainSubmissionBody(db, target, messageId)?.connectorClaim?.cutTurnId,
    savedAt
  )
}
