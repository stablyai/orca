import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import { BACKGROUND_WAKE_SENDER } from '../../../../../shared/orchestration/mailbox/background-wake-sender'
import { presenceReportId } from './worker-turn-stop-report'
import { parsePayload } from './chat-worker-usage-limit-stall-report'

// A start that fails again with nothing new sent is the same news, however often the mailbox retries it.
const REPEATABLE_START_FAILURES = new Set(['providerStartFailed', 'startFailed', 'restartFailed'])

/** This Dispatch's latest mail to its coordinator is its escalation of this same failure kind, and the
 *  worker was sent nothing since: no new work met it. A stall reminder is no new cutoff. */
export function shouldSuppressRepeatFailureReport(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  failureKind: string | undefined,
  continues: boolean
): boolean {
  if (!failureKind || (!continues && !REPEATABLE_START_FAILURES.has(failureKind))) {
    return false
  }
  const row = db.db
    .prepare(
      `SELECT id, sequence,
         CASE WHEN json_valid(payload) THEN json_extract(payload, '$.failureKind') END AS kind,
         CASE WHEN json_valid(payload) THEN json_extract(payload, '$.dispatchId') END AS dispatch
         FROM messages WHERE to_handle = ? AND from_handle = ? ORDER BY sequence DESC LIMIT 1`
    )
    .get(dispatchReportMailbox(db, dispatch), from)
  const cutoff =
    row?.kind === failureKind && row.dispatch === dispatch.id
      ? escalationSequence(db, dispatch.id, row, failureKind)
      : undefined
  // A background task's wake is no new work.
  const mailSql =
    'SELECT 1 FROM messages WHERE to_handle = ? AND sequence > ? AND from_handle != ? LIMIT 1'
  return (
    cutoff !== undefined &&
    !db.db.prepare(mailSql).get(`dispatch:${dispatch.id}`, cutoff, BACKGROUND_WAKE_SENDER)
  )
}

/** A stall reminder is no new cutoff: mail since the escalation it followed up is still new work. */
function escalationSequence(
  db: OrchestrationDb,
  dispatchId: string,
  latest: { id?: unknown; sequence?: unknown },
  failureKind: string
): number | undefined {
  const row = typeof latest.id === 'string' ? db.getMessageById(latest.id) : null
  const payload = parsePayload(row?.payload ?? null)
  if (payload?.stalledSince === undefined) {
    // An earlier notice without a promise cannot supply the new hold's reminder.
    if (failureKind === 'usageLimitReached' && payload?.orcaContinues !== true) {
      return undefined
    }
    return typeof latest.sequence === 'number' ? latest.sequence : undefined
  }
  const generation = readWorkerPresence(db, dispatchId)?.reportedGeneration
  return generation == null
    ? undefined
    : db.getMessageById(presenceReportId(dispatchId, generation))?.sequence
}
