import type { OrchestrationDb } from '../../db/orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import type { MessageRow } from '../../db/orchestration-records'
import { parseObjectPayload } from '../../../rpc/methods/orchestration/messaging/message-payload'

export function openDecisionGateFromMessage(
  db: OrchestrationDb,
  msg: MessageRow,
  onLog: (msg: string) => void
): void {
  onLog(`Decision gate from ${msg.from_handle}: ${msg.subject}`)

  const { taskId, dispatchId, question, options } = parseObjectPayload(msg.payload)
  if (
    typeof taskId !== 'string' ||
    !taskId ||
    typeof dispatchId !== 'string' ||
    !dispatchId ||
    typeof question !== 'string' ||
    !question
  ) {
    onLog('Warning: decision_gate payload needs string taskId, dispatchId and question')
    return
  }

  try {
    db.decisionGates.createGate({
      taskId,
      question,
      options: gateOptionLabels(options, () =>
        onLog(
          `Warning: decision_gate from ${msg.from_handle} sent options that are not a string array; stored them as text labels`
        )
      ),
      requester: {
        handle: msg.from_handle,
        paneKey: msg.sender_pane_key,
        dispatchId
      }
    })
  } catch (error) {
    if (
      error instanceof OrchestrationError &&
      (error.code === 'consumer_fenced' ||
        error.code === 'task_not_startable' ||
        error.code === 'lifecycle_not_found')
    ) {
      onLog(`Rejected decision gate from ${msg.from_handle}: ${error.message}`)
      return
    }
    throw error
  }

  onLog(`Task ${taskId} blocked on decision gate`)
}

// Options are display-only labels, so keep every worker-sent choice visible as text.
function gateOptionLabels(value: unknown, onCoerced: () => void): string[] | undefined {
  if (value === undefined || value === null || value === '') {
    return undefined
  }
  if (
    Array.isArray(value) &&
    value.every((option): option is string => typeof option === 'string')
  ) {
    return value
  }
  onCoerced()
  return (Array.isArray(value) ? value : [value]).map((option: unknown) =>
    typeof option === 'string' ? option : JSON.stringify(option)
  )
}

export function reblockTasksWithPendingGates(db: OrchestrationDb): void {
  // Only explicit human gate resolution may unblock these approval checkpoints. A dispatched task
  // is reblocked once its attempt returns it to ready; completed and failed tasks are final.
  const pendingGates = db.decisionGates.listGates({ status: 'pending' })
  for (const gate of pendingGates) {
    const task = db.tasks.getTask(gate.task_id)
    if (task?.status === 'pending' || task?.status === 'ready') {
      db.taskStatus.updateTaskStatus(gate.task_id, 'blocked')
    }
  }
}
