import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import { getRemoteDispatch } from '../../db/remote-owned/remote-dispatch-records'

export type WorkerDoneIds =
  | { ok: true; taskId: string; dispatchId: string }
  | {
      ok: false
      code: 'missing_task_id' | 'missing_dispatch_id' | 'unknown_dispatch'
      reason: string
    }

// A dispatch names exactly one task, so --dispatch-id can recover an omitted --task-id.
export function resolveWorkerDoneIds(
  db: OrchestrationDb,
  msg: MessageRow,
  payload: Record<string, unknown>
): WorkerDoneIds {
  const dispatchId = nonEmpty(payload.dispatchId)
  const taskField = payload.taskId
  // A number or object is not an omitted id; the old check rejected it as missing_task_id.
  if (taskField !== undefined && taskField !== null && typeof taskField !== 'string') {
    return { ok: false, code: 'missing_task_id', reason: 'worker_done requires taskId.' }
  }
  let taskId = nonEmpty(taskField)
  if (!taskId && dispatchId) {
    taskId =
      db.getDispatchContextById(dispatchId)?.task_id ||
      getRemoteDispatch(db, dispatchId)?.task_id ||
      ''
  }
  if (!taskId) {
    if (dispatchId) {
      return {
        ok: false,
        code: 'unknown_dispatch',
        reason: `worker_done references unknown dispatch ${dispatchId}.`
      }
    }
    return { ok: false, code: 'missing_task_id', reason: missingWorkerDoneIdReason(db, msg) }
  }
  if (!dispatchId) {
    return { ok: false, code: 'missing_dispatch_id', reason: missingWorkerDoneIdReason(db, msg) }
  }
  return { ok: true, taskId, dispatchId }
}

function nonEmpty(value: unknown): string {
  return typeof value === 'string' && value.length > 0 ? value : ''
}

function missingWorkerDoneIdReason(db: OrchestrationDb, msg: MessageRow): string {
  const base = 'worker_done requires --task-id and --dispatch-id.'
  const owners = db.getActiveDispatchMailboxOwners(
    msg.from_handle,
    msg.sender_pane_key ?? undefined
  )
  if (owners.length !== 1) {
    return base
  }
  const only = owners[0]
  return `${base} This sender has one active dispatch: --task-id ${only.task_id} --dispatch-id ${only.id}.`
}
