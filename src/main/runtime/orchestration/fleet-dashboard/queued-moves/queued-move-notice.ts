import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { AgentMailPart } from '../../mailbox/agent-mail-part'
import type { QueuedMove } from '../../db/fleet/queued-move-store'
import { fleetReason } from '../../db/fleet/fleet-event-store'
import { recordFleetEvent } from '../fleet-event-bus'

/** A queued move that did not run: a fleet event (the app toasts it) and a note to the Task's Run. */
export function noticeQueuedMoveFailed(
  runtime: {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  } & {
    parts: { mail: Pick<AgentMailPart, 'notifyMessageArrived'> }
  },
  move: QueuedMove,
  source: { environmentId: string | null; name: string | null },
  reason: string
): void {
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const task = db.tasks.getTask(move.taskId)
  recordFleetEvent(db, {
    kind: 'worker_move_failed',
    environmentId: source.environmentId,
    name: task?.display_name ?? task?.task_title ?? move.dispatchId,
    pool: null,
    dispatchId: move.dispatchId,
    fromName: source.name,
    // Null is this coordinator, as the event text words it.
    toName: move.to === 'here' ? null : move.toName,
    reason: fleetReason(reason)
  })
  if (!task) {
    return
  }
  const id = `msg_queued_move_failed_${move.dispatchId}_${Date.parse(move.requestedAt) || 0}`
  try {
    if (db.inbox.getMessageById(id)) {
      return
    }
    const message = db.messages.insertMessage({
      id,
      from: 'orca',
      to: `run:${task.run_id}`,
      subject: `Queued move of ${move.dispatchId} to ${move.toName} did not run`,
      body: `The move of Dispatch ${move.dispatchId} to ${move.toName}, queued for the end of its turn, did not run: ${reason} The worker stays where it is; move it again or pick another host.`,
      type: 'status',
      priority: 'normal',
      payload: JSON.stringify({
        kind: 'worker_move_queued_failed',
        dispatchId: move.dispatchId,
        taskId: move.taskId,
        to: move.to,
        reason
      }),
      runId: task.run_id
    })
    runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
  } catch (error) {
    console.warn('[fleet] could not tell the Run a queued move failed', move.dispatchId, error)
  }
}
