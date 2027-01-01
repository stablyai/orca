import type { MessageRow } from '../../db/orchestration-records'
import { readMessageSenderDispatch } from '../../db/messages/message-sender-dispatch'
import type { OrchestrationDb } from '../../db/orchestration-db'

/** The paired server's Dispatch a report is of, when that worker sent it. */
export function remoteReportDispatchId(
  db: OrchestrationDb,
  message: Pick<MessageRow, 'id'>,
  payload: { dispatchId: string; taskId?: unknown }
): string | undefined {
  const remote = db.dispatches.remoteDispatch(payload.dispatchId)
  return remote &&
    remote.task_id === payload.taskId &&
    readMessageSenderDispatch(db, message.id)?.dispatchId === remote.dispatch_id
    ? remote.dispatch_id
    : undefined
}
