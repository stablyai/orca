import { beforeJournalRequestWrite } from '../request-failures/journal-writer-request-events'
import { advanceJournalDomainSubmissionRevision } from '../submissions/journal-domain-submission-revision'
import type Database from '../../../sqlite/sync-database'
import {
  JOURNAL_DOMAIN_SUBMISSION_COLUMNS,
  journalDomainSubmissionColumns
} from '../submissions/journal-domain-submission-columns'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { stoppedHistoryCandidate } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { ResolveDispatchInput } from '../journal-store-contracts'
import { settleBotBudgetAcceptedSteer } from '../bot-budget-turn-ownership'
import { agentJournalSubmissionKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalAcceptanceReceipt } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { JournalDomainDispatchOperation } from './journal-domain-dispatch'
import type {
  JournalDomainSubmissionAttempt,
  JournalDomainSubmissionTarget
} from '../submissions/journal-domain-submission-records'
import { journalDomainSubmissionFactsJson } from '../submissions/journal-domain-submission-records'
import { readStoredRejectionFact } from '../projection/journal-dispatch-reducer'
import {
  boundInlineText,
  JOURNAL_DISPATCH_REASON_LIMITS
} from '../item-lifecycle/journal-payload-bounds'

/** Named attempt facts are written together with their public dispatch result. */
export function writeJournalDomainDispatchAttempt(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  attempt: JournalDomainSubmissionAttempt
): void {
  const { submission: next, candidate, handover } = attempt
  beforeJournalRequestWrite(db, target, 'refused-send', next.clientMessageId)
  const payload = JSON.stringify(next)
  advanceJournalDomainSubmissionRevision(db, target, next.clientMessageId, payload)
  db.prepare(`UPDATE journal_submission_attempts SET candidate=?,payload_json=?,
      ${JOURNAL_DOMAIN_SUBMISSION_COLUMNS.map((column) => `${column}=?`).join(',')},
      handover_fence=?,facts_json=?,
      admission_body_json=CASE WHEN ? THEN admission_body_json ELSE NULL END
      WHERE session_id=? AND epoch=? AND message_id=? AND current=1`).run(
    Number(candidate),
    payload,
    ...journalDomainSubmissionColumns(next, attempt.carries),
    handover?.fence ?? null,
    journalDomainSubmissionFactsJson(attempt),
    Number(
      attempt.admission.sourcePlacement !== undefined ||
        next.dispatchState === 'pending' ||
        next.dispatchState === 'unknown' ||
        stoppedHistoryCandidate(next)
    ),
    target.sessionId,
    target.epoch,
    next.clientMessageId
  )
  settleBotBudgetAcceptedSteer(db, target, next)
}

export function latestJournalDomainFamilyAttempt(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  familyId: string | null,
  messageId: string
): boolean {
  if (familyId === null) {
    return true
  }
  const latest = db
    .prepare(`SELECT message_id FROM journal_submission_attempts
    WHERE session_id=? AND epoch=? AND admission_family_id=? AND current=1
    ORDER BY attempt_sequence DESC,attempt_index DESC,ordinal DESC LIMIT 1`)
    .get(target.sessionId, target.epoch, familyId)
  return latest?.message_id === messageId
}

export function journalDomainDispatchInput(
  operation: JournalDomainDispatchOperation,
  submission: AgentJournalSubmission | undefined
): ResolveDispatchInput {
  if (operation.kind !== 'late-dispatch' || operation.input.state !== 'rejected') {
    return operation.input
  }
  const { input } = operation
  return {
    ...input,
    rejection:
      input.unrun && submission?.queuedMessageId !== undefined
        ? { ...input.rejection, neverReachedAgent: true }
        : input.rejection
  }
}

export function settledJournalDomainSubmission(
  previous: AgentJournalSubmission,
  input: ResolveDispatchInput,
  savedAt: number
): AgentJournalSubmission {
  const next: AgentJournalSubmission = {
    ...previous,
    fence: input.fence,
    dispatchState: input.state,
    providerItemId:
      input.state === 'accepted' && input.providerIdentity
        ? agentJournalItemKey(input.providerIdentity)
        : null,
    reason:
      (input.state === 'unknown' || input.state === 'rejected') && input.reason
        ? boundInlineText(input.reason, JOURNAL_DISPATCH_REASON_LIMITS).text
        : null,
    resolvedAt: input.state === 'pending' ? null : savedAt
  }
  delete next.rejection
  delete next.answeredInTurn
  delete next.notAnswered
  delete next.recovered
  if (input.state === 'pending') {
    next.handedOverAt = savedAt
  }
  if (input.state === 'rejected') {
    const rejection = readStoredRejectionFact(input.rejection)
    if (rejection) {
      next.rejection = rejection
    }
    if (input.keptAsQueuedMessageId) {
      next.keptAsQueuedMessageId = input.keptAsQueuedMessageId
    }
    next.answeredInTurn = input.answeredInTurn
      ? {
          turnItemId: agentJournalItemKey(input.answeredInTurn.turn),
          via: input.answeredInTurn.via
        }
      : null
  }
  if (input.state === 'accepted' && input.answeredInTurn) {
    next.answeredInTurn = {
      turnItemId: agentJournalItemKey(input.answeredInTurn.turn),
      via: input.answeredInTurn.via
    }
  }
  if (input.state === 'accepted' && input.notAnswered) {
    next.notAnswered = input.notAnswered
  }
  if (input.recovered) {
    next.recovered = true
  }
  return next
}

export function writeJournalDomainDispatchReceipt(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  clientMessageId: string,
  providerItemId: string,
  cursor: { epoch: string; sequence: number },
  acceptedAt: number
): AgentJournalAcceptanceReceipt {
  db.prepare(`INSERT INTO journal_item_aliases(session_id,epoch,provider_item_id,item_id) VALUES(?,?,?,?)
    ON CONFLICT(session_id,epoch,provider_item_id) DO UPDATE SET item_id=excluded.item_id`).run(
    target.sessionId,
    target.epoch,
    providerItemId,
    agentJournalSubmissionKey(clientMessageId)
  )
  const receipt = { clientMessageId, providerItemId, cursor, acceptedAt }
  db.prepare(`INSERT INTO journal_send_receipts(session_id,epoch,message_id,cursor_sequence,payload_json) VALUES(?,?,?,?,?)
    ON CONFLICT(session_id,epoch,message_id) DO UPDATE SET cursor_sequence=excluded.cursor_sequence,payload_json=excluded.payload_json`).run(
    target.sessionId,
    target.epoch,
    clientMessageId,
    cursor.sequence,
    JSON.stringify(receipt)
  )
  return receipt
}
