import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { OrchestrationError } from '../../orchestration-error'
import { AGENT_PROMPT_STALLED_ERROR } from '../../../terminal/input/agent-prompt-submission-verification'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  DispatchContextRow,
  MessageRow,
  TaskRow,
  WorkerDispatchState
} from '../../db/orchestration-records'

// Unknown start/stop cannot prove exit; the worker's report outranks uncertainty (docs/agents-md-refs/ssh-execution-boundary.md).
export const UNPROVEN_WORKER_STATES = [
  'start_unknown',
  'stop_unknown'
] as const satisfies readonly WorkerDispatchState[]

export const SETTLEABLE_WORKER_STATES = [
  'ready',
  ...UNPROVEN_WORKER_STATES
] as const satisfies readonly WorkerDispatchState[]

export function isWorkerStateIn(
  states: readonly WorkerDispatchState[],
  state: WorkerDispatchState | undefined
): boolean {
  return state !== undefined && states.includes(state)
}

export type WorkerReportRefusal = {
  code: 'dispatch_inactive' | 'worker_identity_changed'
  reason: string
}

/** The one admission rule for a worker's lifecycle report or question: only a stop in flight mutes it. */
export function workerReportRefusal(args: {
  dispatchId: string
  from: string
  workerState: WorkerDispatchState | undefined
  processCurrent: boolean
}): WorkerReportRefusal | null {
  if (args.workerState === 'stopping') {
    return {
      code: 'dispatch_inactive',
      reason: `Dispatch ${args.dispatchId} is stopping; its worker cannot report until worker-stop settles.`
    }
  }
  if (!args.processCurrent) {
    return {
      code: 'worker_identity_changed',
      reason: `${args.from} is not the exact process that owns Dispatch ${args.dispatchId}.`
    }
  }
  return null
}

export function assertWorkerCanReport(args: Parameters<typeof workerReportRefusal>[0]): void {
  const refusal = workerReportRefusal(args)
  if (refusal) {
    throw new OrchestrationError(refusal.code, refusal.reason)
  }
}

/** A first-hand worker report can correct an unobserved prompt failure, even after circuit break,
 *  until a later attempt records its own result (a worker start clears the task's result). */
export function reportCorrectsUnobservedPrompt(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  task: Pick<TaskRow, 'status' | 'result'>
): boolean {
  return (
    (dispatch.status === 'failed' || dispatch.status === 'circuit_broken') &&
    dispatch.last_failure === AGENT_PROMPT_STALLED_ERROR &&
    task.status === 'failed' &&
    !laterAttemptRecordedResult(db, dispatch, task.result)
  )
}

// A reported failure stores one text as both the attempt's last_failure and the task's result.
function laterAttemptRecordedResult(
  db: OrchestrationDb,
  dispatch: Pick<DispatchContextRow, 'id' | 'task_id'>,
  taskResult: string | null
): boolean {
  let later = taskResult === null ? undefined : db.dispatches.getDispatchContext(dispatch.task_id)
  while (later && later.id !== dispatch.id) {
    if (later.last_failure === taskResult) {
      return true
    }
    later = later.retry_of_dispatch_id
      ? db.dispatches.getDispatchContextById(later.retry_of_dispatch_id)
      : undefined
  }
  return false
}

export function canVerifyWorkerReport(db: OrchestrationDb, dispatch: DispatchContextRow): boolean {
  if (dispatch.status === 'pending' || dispatch.status === 'dispatched') {
    return true
  }
  const task = db.tasks.getTask(dispatch.task_id)
  return Boolean(task && reportCorrectsUnobservedPrompt(db, dispatch, task))
}

// Pane break-out changes tab ids; unparseable legacy keys support exact equality only.
function isSamePane(assigneePaneKey: string, senderPaneKey: string): boolean {
  if (assigneePaneKey === senderPaneKey) {
    return true
  }
  const assigneeLeaf = parsePaneKey(assigneePaneKey)?.leafId
  const senderLeaf = parsePaneKey(senderPaneKey)?.leafId
  return Boolean(assigneeLeaf && senderLeaf && assigneeLeaf === senderLeaf)
}

export function hasLifecycleAuthority(
  dispatch: { assignee_handle: string | null; assignee_pane_key: string | null },
  msg: Pick<MessageRow, 'from_handle' | 'sender_pane_key'>
): boolean {
  if (dispatch.assignee_pane_key) {
    return Boolean(
      msg.sender_pane_key && isSamePane(dispatch.assignee_pane_key, msg.sender_pane_key)
    )
  }
  // Legacy rows require the recorded handle; payload knowledge alone grants no authority.
  return dispatch.assignee_handle === msg.from_handle
}
