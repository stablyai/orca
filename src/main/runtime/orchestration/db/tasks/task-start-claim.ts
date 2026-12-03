import { transitionLifecycleWithDb } from '../lifecycle-transition'
import type { TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import {
  taskNotFoundError,
  taskNotStartableError
} from '../../coordinator/dispatch/task-dispatch-refusal'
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
    // The server checks the rest of the retry chain on its own attempt; here it must be the Task's latest.
    if (
      start.retryOf !== undefined &&
      (placement?.environment_id !== start.onServer ||
        placement.dispatch_id !== start.retryOf ||
        !['failed', 'blocked'].includes(task.status))
    ) {
      throw taskNotStartableError(
        db,
        `Task ${task.id} cannot retry from Dispatch ${start.retryOf}.`,
        task,
        start.retryOf
      )
    }
    if (start.retryOf === undefined) {
      requireReadyTask(db, task)
    }
    return { priorFailures: 0 }
  }
  let priorFailures = 0
  const remotePrior =
    start.retryOf && placement?.dispatch_id === start.retryOf
      ? getRemoteDispatch(db, start.retryOf)
      : undefined
  if (remotePrior) {
    // The Task's latest attempt ran on a paired server: a retry here follows it by the same rule.
    if (
      !isRemoteAttemptSettledForRetry(remotePrior) ||
      !['failed', 'blocked'].includes(task.status)
    ) {
      throw taskNotStartableError(
        db,
        `Task ${task.id} cannot retry from Dispatch ${start.retryOf}.`,
        task,
        start.retryOf
      )
    }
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
    // Context-only Dispatches have no worker row; read settlement from the Dispatch itself.
    const priorSettled = priorWorker
      ? ['failed', 'stopped', 'abandoned'].includes(priorWorker.state)
      : prior?.status === 'failed'
    if (
      !prior ||
      prior.task_id !== task.id ||
      latest?.id !== prior.id ||
      // A later attempt on a paired server, not the local one named, is the Task's latest.
      placement?.dispatch_id != null ||
      !priorSettled ||
      // A worker that exited put its Task back to ready; retrying from it is retrying that attempt.
      !['failed', 'blocked', 'ready'].includes(task.status)
    ) {
      throw taskNotStartableError(
        db,
        `Task ${task.id} cannot retry from Dispatch ${start.retryOf}.`,
        task,
        start.retryOf
      )
    }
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

/** A Task its paired coordinator reopened gets a new attempt here once its latest attempt settled. */
export function reopenSettledAdoptedTask(
  db: OrchestrationDb,
  task: TaskRow,
  runId: string | undefined
): void {
  if (task.run_id !== runId) {
    throw taskNotFoundError(`Task ${task.id} was not found in Run ${runId ?? ''}.`, {
      taskId: task.id
    })
  }
  const latest = db.getDispatchContext(task.id)
  const worker = latest ? db.getWorkerDispatch(latest.id) : undefined
  const settled = worker
    ? ['succeeded', 'failed', 'stopped', 'abandoned'].includes(worker.state)
    : !latest || ['completed', 'failed', 'circuit_broken'].includes(latest.status)
  // A pending Task still waits on its dependencies; the ordinary promotion readies it.
  if (settled && task.status !== 'ready' && task.status !== 'pending') {
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: task.id,
      from: task.status,
      to: 'ready'
    })
  }
}
