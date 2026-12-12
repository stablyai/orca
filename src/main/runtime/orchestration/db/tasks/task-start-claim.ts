import type { TaskRow, TaskStatus } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import type { OrchestrationError } from '../../orchestration-error'
import type { RetryRefusal } from '../../../../../shared/orchestration/orchestration-dispatch-refusal-contract'
import { taskNotStartableError } from '../../coordinator/dispatch/task-dispatch-refusal'
import {
  getLiveRemotePlacement,
  retireRemotePlacement
} from '../remote-owned/remote-placement-hold'
import {
  getRemoteDispatch,
  isRemoteAttemptSettledForRetry
} from '../remote-owned/remote-dispatch-records'

/**
 * The one claim every start of a Task passes, inside its caller's write transaction: a start here,
 * or a start placed on a paired server (`onServer`). While a start is being placed on a server, its
 * reservation is the Task's claim and every other start is refused.
 */
export function claimTaskForStart(
  db: OrchestrationDb,
  task: TaskRow,
  start: { retryOf?: string; onServer?: string; retriesAttemptHere?: boolean }
): { priorFailures: number } {
  const placement = getLiveRemotePlacement(db, task.id)
  if (placement?.state === 'reserved') {
    throw taskNotStartableError(
      db,
      `Task ${task.id} is ${task.status}; only a ready Task can start.`,
      task
    )
  }
  const { retryOf } = start
  // A retry of an attempt that ran here is checked as a retry here, wherever it is placed.
  if (start.onServer !== undefined && !start.retriesAttemptHere) {
    if (retryOf === undefined) {
      requireReadyTask(db, task)
      return { priorFailures: 0 }
    }
    // The server checks the rest of the retry chain on its own attempt; here it must be the Task's latest.
    if (placement?.dispatch_id !== retryOf) {
      throw retryRefusedError(db, task, retryOf, {
        failedCondition: 'not_latest_dispatch',
        latestDispatchId: placement?.dispatch_id ?? db.getDispatchContext(task.id)?.id ?? null
      })
    }
    if (placement.environment_id !== start.onServer) {
      throw retryRefusedError(db, task, retryOf, { failedCondition: 'prior_on_other_server' })
    }
    requireRetryableStatus(db, task, retryOf, ['failed', 'blocked'])
    return { priorFailures: 0 }
  }
  let priorFailures = 0
  const remotePrior =
    retryOf && placement?.dispatch_id === retryOf ? getRemoteDispatch(db, retryOf) : undefined
  if (remotePrior) {
    // The Task's latest attempt ran on a paired server: a retry here follows it by the same rule.
    if (!isRemoteAttemptSettledForRetry(remotePrior)) {
      throw retryRefusedError(db, task, remotePrior.dispatch_id, {
        failedCondition: 'prior_not_settled',
        priorWorkerState: remotePrior.worker_state,
        priorDispatchStatus: remotePrior.status
      })
    }
    requireRetryableStatus(db, task, remotePrior.dispatch_id, ['failed', 'blocked'])
  } else if (retryOf) {
    const prior = db.getDispatchContextById(retryOf)
    const priorWorker = db.getWorkerDispatch(retryOf)
    const latest = db.getDispatchContext(task.id)
    if (prior?.task_id === task.id && prior.status === 'circuit_broken') {
      throw taskNotStartableError(
        db,
        `Task ${task.id} failed ${prior.failure_count} times, so Orca will not retry it again (last error: ${prior.last_failure ?? 'unknown'}). Report the failure to the user instead of retrying.`,
        task,
        { retryOf, failedCondition: 'circuit_broken', failureCount: prior.failure_count }
      )
    }
    if (!prior) {
      throw retryRefusedError(db, task, retryOf, { failedCondition: 'prior_dispatch_not_found' })
    }
    if (prior.task_id !== task.id) {
      throw retryRefusedError(db, task, retryOf, {
        failedCondition: 'prior_dispatch_other_task',
        priorTaskId: prior.task_id
      })
    }
    // A later attempt on a paired server, not the local one named, is the Task's latest.
    if (latest?.id !== prior.id || placement?.dispatch_id != null) {
      throw retryRefusedError(db, task, retryOf, {
        failedCondition: 'not_latest_dispatch',
        latestDispatchId: placement?.dispatch_id ?? latest?.id ?? null
      })
    }
    // Context-only Dispatches have no worker row; read settlement from the Dispatch itself.
    const priorSettled = priorWorker
      ? ['failed', 'stopped', 'abandoned'].includes(priorWorker.state)
      : prior.status === 'failed'
    if (!priorSettled) {
      throw retryRefusedError(db, task, retryOf, {
        failedCondition: 'prior_not_settled',
        priorWorkerState: priorWorker?.state ?? null,
        priorDispatchStatus: prior.status
      })
    }
    // A worker that exited put its Task back to ready; retrying from it is retrying that attempt.
    requireRetryableStatus(db, task, retryOf, ['failed', 'blocked', 'ready'])
    // Only a retry chain inherits failures; a fresh start after a worker exit keeps its own count.
    priorFailures = prior.failure_count
  } else {
    requireReadyTask(db, task)
  }
  retireRemotePlacement(db, task.id)
  return { priorFailures }
}

function requireReadyTask(db: OrchestrationDb, task: TaskRow): void {
  if (task.status !== 'ready') {
    throw taskNotStartableError(
      db,
      `Task ${task.id} is ${task.status}; only a ready Task can start.`,
      task
    )
  }
}

function requireRetryableStatus(
  db: OrchestrationDb,
  task: TaskRow,
  retryOf: string,
  retryableStatuses: readonly TaskStatus[]
): void {
  if (!retryableStatuses.includes(task.status)) {
    throw retryRefusedError(db, task, retryOf, {
      failedCondition: 'task_status_not_retryable',
      retryableStatuses
    })
  }
}

type RetryCheckRefusal = Exclude<RetryRefusal, { failedCondition: 'circuit_broken' }>

function retryRefusedError(
  db: OrchestrationDb,
  task: TaskRow,
  retryOf: string,
  refusal: RetryCheckRefusal
): OrchestrationError {
  return taskNotStartableError(
    db,
    `Task ${task.id} cannot retry from Dispatch ${retryOf}: ${retryRefusalReason(task, refusal)}.`,
    task,
    { retryOf, ...refusal }
  )
}

function retryRefusalReason(task: TaskRow, refusal: RetryCheckRefusal): string {
  switch (refusal.failedCondition) {
    case 'prior_dispatch_not_found':
      return 'no Dispatch has that id'
    case 'prior_dispatch_other_task':
      return `that Dispatch is an attempt of Task ${refusal.priorTaskId}`
    case 'not_latest_dispatch':
      return refusal.latestDispatchId
        ? `Dispatch ${refusal.latestDispatchId} is the Task's latest attempt`
        : 'the Task has no attempt to retry'
    case 'prior_on_other_server':
      return 'it ran on a different paired server than --on names'
    case 'prior_not_settled':
      if (refusal.priorWorkerState === 'succeeded') {
        return 'its worker succeeded, and --retry-of only retries a failed, stopped or abandoned worker'
      }
      return refusal.priorWorkerState === null
        ? `that Dispatch is ${refusal.priorDispatchStatus}, and --retry-of only retries a failed one`
        : `its worker is ${refusal.priorWorkerState}, and --retry-of only retries a failed, stopped or abandoned worker`
    case 'task_status_not_retryable': {
      const statuses = refusal.retryableStatuses
      return `the Task is ${task.status}, and --retry-of only retries a ${statuses.slice(0, -1).join(', ')} or ${statuses.at(-1)} Task`
    }
  }
}
