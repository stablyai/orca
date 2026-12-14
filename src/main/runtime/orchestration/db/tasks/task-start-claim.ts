import type { TaskRow, TaskStatus } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import type { OrchestrationError } from '../../orchestration-error'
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
  // A retry of an attempt that ran here is checked as a retry here, wherever it is placed.
  if (start.onServer !== undefined && !start.retriesAttemptHere) {
    if (start.retryOf === undefined) {
      requireReadyTask(db, task)
      return { priorFailures: 0 }
    }
    // The server checks the rest of the retry chain on its own attempt; here it must be the Task's latest.
    if (placement?.dispatch_id !== start.retryOf) {
      throw retryRefused(
        db,
        task,
        start.retryOf,
        notLatestReason(placement?.dispatch_id ?? db.getDispatchContext(task.id)?.id)
      )
    }
    if (placement.environment_id !== start.onServer) {
      throw retryRefused(
        db,
        task,
        start.retryOf,
        `it ran on a different paired server than --on names. See which one with orca orchestration worker-show --dispatch ${start.retryOf}`
      )
    }
    requireRetryableStatus(db, task, start.retryOf, ['failed', 'blocked'])
    return { priorFailures: 0 }
  }
  let priorFailures = 0
  const remotePrior =
    start.retryOf && placement?.dispatch_id === start.retryOf
      ? getRemoteDispatch(db, start.retryOf)
      : undefined
  if (remotePrior) {
    // The Task's latest attempt ran on a paired server: a retry here follows it by the same rule.
    if (!isRemoteAttemptSettledForRetry(remotePrior)) {
      throw retryRefused(
        db,
        task,
        remotePrior.dispatch_id,
        unsettledReason(remotePrior.dispatch_id, remotePrior.worker_state, remotePrior.status)
      )
    }
    requireRetryableStatus(db, task, remotePrior.dispatch_id, ['failed', 'blocked'])
  } else if (start.retryOf) {
    const prior = db.getDispatchContextById(start.retryOf)
    const priorWorker = db.getWorkerDispatch(start.retryOf)
    const latest = db.getDispatchContext(task.id)
    if (prior?.task_id === task.id && prior.status === 'circuit_broken') {
      throw taskNotStartableError(
        db,
        `Task ${task.id} failed ${prior.failure_count} times, so Orca will not retry it again (last error: ${prior.last_failure ?? 'unknown'}). Report the failure to the user instead of retrying.`,
        task,
        start.retryOf,
        prior.failure_count
      )
    }
    if (!prior) {
      throw retryRefused(db, task, start.retryOf, 'no Dispatch has that id')
    }
    if (prior.task_id !== task.id) {
      throw retryRefused(
        db,
        task,
        start.retryOf,
        `it is an attempt of Task ${prior.task_id}. To retry it, pass --task ${prior.task_id}`
      )
    }
    // A later attempt on a paired server, not the local one named, is the Task's latest.
    if (latest?.id !== prior.id || placement?.dispatch_id != null) {
      throw retryRefused(
        db,
        task,
        start.retryOf,
        notLatestReason(placement?.dispatch_id ?? latest?.id)
      )
    }
    // Context-only Dispatches have no worker row; read settlement from the Dispatch itself.
    const priorSettled = priorWorker
      ? ['failed', 'stopped', 'abandoned'].includes(priorWorker.state)
      : prior.status === 'failed'
    if (!priorSettled) {
      throw retryRefused(
        db,
        task,
        start.retryOf,
        unsettledReason(start.retryOf, priorWorker?.state ?? null, prior.status)
      )
    }
    // A worker that exited put its Task back to ready; retrying from it is retrying that attempt.
    requireRetryableStatus(db, task, start.retryOf, ['failed', 'blocked', 'ready'])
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
  retryable: TaskStatus[]
): void {
  if (!retryable.includes(task.status)) {
    const allowed = `${retryable.slice(0, -1).join(', ')} or ${retryable.at(-1)}`
    const restart = task.status === 'ready' ? '. Start it without --retry-of' : ''
    throw retryRefused(
      db,
      task,
      retryOf,
      `the Task is ${task.status}, and --retry-of only retries a ${allowed} Task${restart}`
    )
  }
}

function notLatestReason(latestId: string | undefined): string {
  return latestId
    ? `Dispatch ${latestId} is the Task's latest attempt. Retry with --retry-of ${latestId} once its worker has failed, stopped or been abandoned`
    : 'the Task has no attempt to retry. Start it without --retry-of'
}

function unsettledReason(retryOf: string, workerState: string | null, status: string): string {
  if (workerState === 'succeeded') {
    return `its worker succeeded, and --retry-of only retries a failed, stopped or abandoned worker. To have it rework its result, send it a follow-up with orca orchestration send --to dispatch:${retryOf} --subject "<topic>" --body "<what to change>"`
  }
  return workerState === null
    ? `that Dispatch is ${status}, and --retry-of only retries a failed one`
    : `its worker is ${workerState}. Wait for its worker_done or end it with orca orchestration worker-stop --dispatch ${retryOf}, then retry`
}

function retryRefused(
  db: OrchestrationDb,
  task: TaskRow,
  retryOf: string,
  reason: string
): OrchestrationError {
  return taskNotStartableError(
    db,
    `Task ${task.id} cannot retry from Dispatch ${retryOf}: ${reason}.`,
    task,
    retryOf
  )
}
