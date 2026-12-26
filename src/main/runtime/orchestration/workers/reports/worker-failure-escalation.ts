import { buildOrchestrationTaskDisplayMetadata } from '../../../../../shared/orchestration/orchestration-task-display'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, MessageRow } from '../../db/orchestration-records'
import {
  replaceWrappedDispatchCapabilities,
  stringifyRedactedPayload
} from '../../terminal-authority/views/worker-terminal-redaction'

export type WorkerFailureEscalation = {
  /** The worker's own handle: the escalation is from it. */
  from: string
  /** Resolve caller-specific routing inside the failure boundary. Defaults to the owning Run. */
  mailbox?: () => string
  /** Builds the subject and body around the task's display name, `"<title>" (<task id>)`. */
  describe: (task: string) => { subject: string; body: string }
  payload: Record<string, unknown>
  /** Stable when one failure can be reported more than once; an existing id is not sent again. */
  id?: string
  /** News that needs no action (a prompt that closed): normal status mail, not a high escalation. */
  notice?: true
  /** Store as read and delivered on insert so the coordinator does not receive a redundant echo. */
  handled?: true
}

/** Escalate terminal/chat failures through one coordinator-mail path; mail failure must never break worker failure handling. */
export function escalateWorkerFailure(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'id' | 'run_id' | 'task_id'>,
  escalation: WorkerFailureEscalation,
  notify: (handle: string, messageType: string) => void
): MessageRow | null {
  try {
    if (escalation.id && db.inbox.getMessageById(escalation.id)) {
      return null
    }
    const owningRun = db.runs.getRun(dispatch.run_id)
    const to =
      owningRun && owningRun.legacy !== 1
        ? (escalation.mailbox?.() ?? `run:${owningRun.id}`)
        : (db.coordinatorRuns.getActiveCoordinatorRun()?.coordinator_handle ?? null)
    if (!to) {
      return null
    }
    const task = db.tasks.getTask(dispatch.task_id, dispatch.run_id)
    // Prefer explicit titles; bound derived titles to one line so raw specs cannot break escalation banners.
    const title =
      typeof task?.spec === 'string'
        ? buildOrchestrationTaskDisplayMetadata({
            spec: task.spec,
            taskTitle: task.task_title,
            displayName: task.display_name
          }).taskTitle
        : ''
    const { subject, body } = escalation.describe(
      title ? `"${title}" (${dispatch.task_id})` : dispatch.task_id
    )
    const message = db.messages.insertMessage({
      senderUnverified: false,
      ...(escalation.id ? { id: escalation.id } : {}),
      from: escalation.from,
      to,
      subject: replaceWrappedDispatchCapabilities(subject).value,
      body: replaceWrappedDispatchCapabilities(body).value,
      type: escalation.notice ? 'status' : 'escalation',
      priority: escalation.notice ? 'normal' : 'high',
      payload: stringifyRedactedPayload(escalation.payload),
      runId: dispatch.run_id,
      // A peer Run's queue then carries the Dispatch home with it, as it does a worker's own mail.
      senderDispatchId: dispatch.id,
      ...(escalation.handled ? { handled: true as const } : {})
    })
    notify(message.to_handle, message.type)
    return message
  } catch (error) {
    console.warn('[orchestration] failed to escalate worker failure', {
      dispatchId: dispatch.id,
      runId: dispatch.run_id,
      error
    })
    return null
  }
}
