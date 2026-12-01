import { updateDispatchProgressNoteInTransaction } from '../../db/dispatch-context/dispatch-progress'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { dispatchReportMailbox } from '../reports/dispatch-report-mailbox'
import type { WorkerReportMail } from './worker-turn-stop-report'

export function recordUsageLimitNote(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  { id, subject, payload }: WorkerReportMail,
  continuesAt: number
): boolean {
  if (db.getMessageById(id)) {
    return true
  }
  const at = new Date(continuesAt).toISOString()
  const note = `Usage limit reached. Orca is scheduled to continue this worker at ${at}.`
  if (
    !updateDispatchProgressNoteInTransaction(db, { dispatchId: dispatch.id, note, starting: true })
  ) {
    return false
  }
  // The stall reminder uses the same durable report ID as a waking usage-limit report.
  db.insertMessage({
    id,
    from,
    to: dispatchReportMailbox(db, dispatch),
    subject,
    body: note,
    type: 'status',
    deliveryContract: 'audit_only',
    runId: dispatch.run_id,
    payload: JSON.stringify({ taskId: dispatch.task_id, ...payload })
  })
  return true
}
