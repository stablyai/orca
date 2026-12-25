import { OrchestrationError } from '../../orchestration-error'
import { AGENT_PROMPT_STALLED_ERROR } from '../../../terminal/input/agent-prompt-submission-verification'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type {
  DispatchContextRow,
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
 *  until a later attempt fails for its own reason. */
export function reportCorrectsUnobservedPrompt(
  db: OrchestrationDb,
  dispatch: DispatchContextRow,
  task: Pick<TaskRow, 'status'>
): boolean {
  return (
    isFailedDispatch(dispatch) &&
    dispatch.last_failure === AGENT_PROMPT_STALLED_ERROR &&
    task.status === 'failed' &&
    !hasLaterFailedRun(db, dispatch)
  )
}

function isFailedDispatch({ status }: Pick<DispatchContextRow, 'status'>): boolean {
  return status === 'failed' || status === 'circuit_broken'
}

// A failed start keeps the stage it failed at.
const FAILED_RUN_STAGES = ['settled', 'process_exited', 'agent_session_lost']

function hasLaterFailedRun(db: OrchestrationDb, dispatch: DispatchContextRow): boolean {
  let later = db.getDispatchContext(dispatch.task_id)
  while (later && later.id !== dispatch.id) {
    const worker = db.getWorkerDispatch(later.id)
    if (
      isFailedDispatch(later) &&
      later.last_failure !== AGENT_PROMPT_STALLED_ERROR &&
      (!worker || FAILED_RUN_STAGES.includes(worker.stage))
    ) {
      return true
    }
    later = later.retry_of_dispatch_id
      ? db.getDispatchContextById(later.retry_of_dispatch_id)
      : undefined
  }
  return false
}
