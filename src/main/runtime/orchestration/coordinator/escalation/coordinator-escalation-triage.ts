import type { OrchestrationDb } from '../../db/orchestration-db'
import type { MessageRow } from '../../db/orchestration-records'
import { parseObjectPayload } from '../../../rpc/methods/orchestration/messaging/message-payload'

/** Returns the task id when the escalation broke the circuit (task is now failed), else null. */
export function applyEscalationToDispatch(
  db: OrchestrationDb,
  msg: MessageRow,
  onLog: (msg: string) => void
): string | null {
  const { taskId, dispatchId } = parseObjectPayload(msg.payload)
  if (typeof taskId !== 'string' || !taskId || typeof dispatchId !== 'string' || !dispatchId) {
    onLog(`Rejected escalation from ${msg.from_handle}: missing exact Dispatch binding`)
    return null
  }

  const task = db.tasks.getTask(taskId)
  if (!task || task.status === 'completed' || task.status === 'failed') {
    return null
  }

  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch || dispatch.task_id !== taskId) {
    onLog(`Rejected escalation from ${msg.from_handle}: Dispatch does not own Task ${taskId}`)
    return null
  }
  if (
    !db.dispatchLookup.isDispatchMessageSender({
      dispatchId: dispatch.id,
      handle: msg.from_handle,
      paneKey: msg.sender_pane_key,
      allowCanonicalDispatchHandle: true
    })
  ) {
    onLog(`Rejected escalation from ${msg.from_handle}: it does not own Task ${taskId}`)
    return null
  }

  const worker = db.workerDispatches.getWorkerDispatch(dispatch.id)
  if (worker && !['failed', 'succeeded', 'stopped', 'abandoned'].includes(worker.state)) {
    onLog(
      `Task ${taskId} remains dispatched until supervised worker ${dispatch.id} stops or reports.`
    )
    return null
  }

  // failDispatch advances the circuit breaker and requeues below-threshold tasks.
  const updated = db.dispatchCompletion.failDispatch(dispatch.id, msg.subject)
  if (updated?.status === 'circuit_broken') {
    onLog(`Task ${taskId} circuit broken after repeated failures`)
    db.taskStatus.updateTaskStatus(taskId, 'failed', `Circuit broken: ${msg.subject}`)
    return taskId
  }
  onLog(`Task ${taskId} will be retried (failure ${updated?.failure_count ?? 0}/3)`)
  return null
}
