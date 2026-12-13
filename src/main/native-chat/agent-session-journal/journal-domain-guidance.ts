import { readAgentJournalTurn } from '../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { readJournalDomainDispatchItem } from './journal-domain-dispatch-placement'
import { QueuedMessageNotConsumableError } from './queued-messages/queued-message-consume-error'
import type Database from '../../sqlite/sync-database'
import { readJournalDomainTurnScope } from './journal-domain-turn-scope'
import type { JournalWriterOperation } from './journal-writer-command'
import type { JournalDomainQueueRow } from './journal-domain-queue-rows'
import type { JournalDomainSubmissionTarget } from './journal-domain-submission-records'
import type { JournalStopEvent } from './durable-rows/journal-row-schema'

export function claimGuideScope(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  operation: Extract<JournalWriterOperation, { kind: 'submission' }>,
  selected: JournalDomainQueueRow | null,
  savedAt: number
) {
  const { input } = operation
  const guide = input.guidanceOnly
  if (!guide) {
    return null
  }
  const prefix = [target.sessionId, target.epoch]
  const guideScope = readJournalDomainTurnScope(db, target, input.body)
  const turn =
    guideScope?.kind === 'turn'
      ? readAgentJournalTurn(
          readJournalDomainDispatchItem(db, target, guideScope.turnItemId)?.item.body
        )
      : null
  if (
    !selected ||
    !operation.consume ||
    turn?.state !== 'running' ||
    turn.turnId !== guide.primaryTurnId ||
    selected.revision !== guide.expectedRowRevision ||
    db
      .prepare(
        'SELECT 1 FROM journal_edit_leases WHERE session_id=? AND epoch=? AND message_id=? AND card_revision=? AND expires_at>?'
      )
      .get(...prefix, selected.card.messageId, selected.revision, savedAt)
  ) {
    throw new QueuedMessageNotConsumableError(
      operation.consume?.messageId ?? input.clientMessageId,
      operation.consume?.expect ?? 'waiting'
    )
  }
  return guideScope
}
export function latchGuideStop(
  db: Database.Database,
  target: JournalDomainSubmissionTarget,
  event: JournalStopEvent
) {
  if (event.reason === 'user-stop' || event.reason === 'user-close') {
    db.prepare(`UPDATE journal_submission_attempts INDEXED BY journal_submission_recovery SET facts_json=json_set(facts_json,'$.admission.guidanceOnly.stop',json_object('reason',?,'stoppedAt',?))
 WHERE session_id=? AND epoch=? AND current=1 AND (dispatch_state='pending' OR (dispatch_state='unknown' AND recovered=0))
 AND json_type(facts_json,'$.admission.guidanceOnly')='object' AND json_type(facts_json,'$.admission.guidanceOnly.stop') IS NULL`).run(
      event.reason === 'user-stop' ? 'stop' : 'close',
      event.at,
      target.sessionId,
      target.epoch
    )
  }
}
