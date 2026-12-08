import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import type { MessageRow } from '../../db/orchestration-records'

export function openDecisionGateFromMessage(
  db: OrchestrationDb,
  msg: MessageRow,
  onLog: (msg: string) => void
): void {
  onLog(`Decision gate from ${msg.from_handle}: ${msg.subject}`)

  let payload: { taskId?: string; dispatchId?: string; question?: string; options?: string[] } = {}
  if (msg.payload) {
    try {
      payload = JSON.parse(msg.payload)
    } catch {
      return
    }
  }

  if (!payload.taskId || !payload.dispatchId || !payload.question) {
    onLog(`Warning: decision_gate missing taskId, dispatchId, or question`)
    return
  }

  try {
    db.createGate({
      taskId: payload.taskId,
      question: payload.question,
      options: payload.options,
      requester: {
        handle: msg.from_handle,
        paneKey: msg.sender_pane_key,
        dispatchId: payload.dispatchId
      }
    })
  } catch (error) {
    if (
      error instanceof OrchestrationError &&
      (error.code === 'consumer_fenced' || error.code === 'task_not_startable')
    ) {
      onLog(`Rejected decision gate from ${msg.from_handle}: ${error.message}`)
      return
    }
    throw error
  }

  onLog(`Task ${payload.taskId} blocked on decision gate`)
}

export function reblockTasksWithPendingGates(db: OrchestrationDb): void {
  // Only explicit human gate resolution may unblock these approval checkpoints. A dispatched task
  // is reblocked once its attempt returns it to ready; completed and failed tasks are final.
  const pendingGates = db.listGates({ status: 'pending' })
  for (const gate of pendingGates) {
    const task = db.getTask(gate.task_id)
    if (task?.status === 'pending' || task?.status === 'ready') {
      db.updateTaskStatus(gate.task_id, 'blocked')
    }
  }
}
