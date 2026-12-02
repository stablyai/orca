import { englishTranslate } from '../../../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../../construction/runtime-desktop-surface'
import { updateDispatchProgressNoteInTransaction } from '../../db/dispatch-context/dispatch-progress'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow } from '../../db/orchestration-records'
import { activeCreatorDispatch } from '../reports/dispatch-report-mailbox'
import type { WorkerReportMail } from './worker-turn-stop-report'

/** Only this host can wake the coordinator if its scheduled continue stalls. */
export function usageLimitNoteMailbox(
  db: OrchestrationDb,
  dispatch: DispatchContextRow
): string | undefined {
  if (db.getPeerRun(dispatch.run_id) || db.getFederatedDispatch(dispatch.id)) {
    return undefined
  }
  const creator = activeCreatorDispatch(db, dispatch)
  if (creator) {
    return db.getFederatedDispatch(creator.id) ? undefined : `dispatch:${creator.id}`
  }
  return `run:${dispatch.run_id}`
}

export function recordUsageLimitNote(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  from: string,
  { id, subject, payload }: WorkerReportMail,
  continuesAt: number
): boolean {
  const to = usageLimitNoteMailbox(db, dispatch)
  if (!to) {
    return false
  }
  if (db.getMessageById(id)) {
    return true
  }
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const note = translate(
    'orchestration.progressNote.scheduledUsageLimit',
    'Usage limit reached. Orca is scheduled to continue this worker at {{timestamp}}.',
    { timestamp: new Date(continuesAt).toISOString() }
  )
  if (
    !updateDispatchProgressNoteInTransaction(db, { dispatchId: dispatch.id, note, starting: true })
  ) {
    return false
  }
  // The stall reminder uses the same durable report ID as a waking usage-limit report.
  db.insertMessage({
    id,
    from,
    to,
    subject,
    body: note,
    type: 'status',
    deliveryContract: 'audit_only',
    runId: dispatch.run_id,
    payload: JSON.stringify({ taskId: dispatch.task_id, ...payload })
  })
  return true
}
