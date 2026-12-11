import type { OrchestrationDb } from '../orchestration-db'
import { isRemoteDispatchTerminal, type RemoteDispatchRow } from './remote-dispatch-records'
import type { RemoteRunLinkRow } from './remote-run-links'

export function remoteDispatchProgress(
  record: RemoteDispatchRow
): { note: string; updatedAt: string | null } | null {
  return record.status === 'dispatched' &&
    !record.task_settled_here &&
    !isRemoteDispatchTerminal(record) &&
    record.progress_note
    ? { note: record.progress_note, updatedAt: record.progress_updated_at }
    : null
}

export function recordRemoteDispatchProgress(
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  dispatch: { id: string; taskId: string },
  progress: { note: string; updatedAt: string }
): void {
  db.withProgressOnlyWorkerStatusNotice(() =>
    db.db
      .prepare(
        `UPDATE remote_dispatches SET progress_note = ?, progress_updated_at = ?
         WHERE dispatch_id = ? AND conversation_id = ? AND task_id = ?
           AND status = 'dispatched' AND task_settled_here = 0
           AND (progress_note IS NOT ? OR progress_updated_at IS NOT ?)`
      )
      .run(
        progress.note,
        progress.updatedAt,
        dispatch.id,
        link.conversation_id,
        dispatch.taskId,
        progress.note,
        progress.updatedAt
      )
  )
}
