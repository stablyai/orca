import type { WorkerWaitResult } from '#shared/orchestration/workers/orchestration-worker-wait'
import { capToolOutput } from '#shared/tool-output-limits'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { DispatchContextRow } from '../../../../orchestration/db/orchestration-records'
import { exposeUtcTimestamp } from '../../../../orchestration/db/utc-timestamp'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { WORKER_SETTLED_STATE_SET } from '../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { parseObjectPayload } from '../messaging/message-payload'

export async function waitForWorker(
  db: OrchestrationDb,
  dispatch: string,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<WorkerWaitResult> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    if (signal?.aborted || db.isClosed) {
      throw new OrchestrationError('worker_wait_cancelled', 'The worker wait was cancelled.')
    }
    const remaining = Math.ceil(deadline - performance.now())
    const result = readWorkerResult(db, dispatch, remaining <= 0)
    if (result) {
      return result
    }
    await waitForChange(db, dispatch, remaining, signal)
  }
}

// A notice can come from inside a transaction. Resume after it commits or rolls back.
function waitForChange(
  db: OrchestrationDb,
  dispatchId: string,
  remaining: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve) => {
    const wake = (): void => {
      clearTimeout(timer)
      unsubscribe()
      offClose()
      signal?.removeEventListener('abort', wake)
      resolve()
    }
    const timer = setTimeout(wake, remaining)
    const offClose = db.onClose(wake)
    const unsubscribe = db.crewChanges.subscribe((change) => {
      if (change.has('topology') && (!change.dispatchIds || change.dispatchIds.has(dispatchId))) {
        wake()
      }
    })
    signal?.addEventListener('abort', wake, { once: true })
  })
}

function readWorkerResult(
  db: OrchestrationDb,
  dispatchId: string,
  expired: boolean
): WorkerWaitResult | null {
  const dispatch = db.dispatches.getDispatchContextById(dispatchId)
  if (!dispatch) {
    throw new OrchestrationError('dispatch_not_found', `Dispatch ${dispatchId} was not found.`)
  }
  const worker = db.workerDispatches.getWorkerDispatch(dispatchId)
  if (!worker) {
    throw new OrchestrationError(
      'worker_not_supervised',
      'Use worker-wait with a worker-start Dispatch.'
    )
  }
  const { state } = worker
  const timedOut = !WORKER_SETTLED_STATE_SET.has(state)
  if (timedOut && !expired) {
    return null
  }
  const message = timedOut
    ? undefined
    : (db.inbox.getAcceptedWorkerReport(dispatchId, dispatch.run_id) ??
      legacyReport(db, dispatch, state))
  const payload = parseObjectPayload(message?.payload ?? null)
  const files = payload.filesModified
  let error: WorkerWaitResult['error'] = null
  if (timedOut) {
    error = {
      code: 'worker_wait_timeout',
      message: 'The worker has not settled. Wait again with the same Dispatch ID.'
    }
  } else if (state !== 'succeeded') {
    error = {
      code:
        state === 'stopped'
          ? 'worker_stopped'
          : state === 'abandoned'
            ? 'worker_abandoned'
            : 'worker_failed',
      message: capToolOutput(
        message?.subject || worker.last_error || dispatch.last_failure || `Worker ${state}.`,
        'See worker-show for details.'
      )
    }
  }
  return {
    dispatchId,
    taskId: dispatch.task_id,
    runId: dispatch.run_id,
    state,
    dispatchedAt: exposeUtcTimestamp(dispatch.dispatched_at),
    completedAt: timedOut ? null : exposeUtcTimestamp(dispatch.completed_at ?? worker.updated_at),
    outcome: timedOut ? null : state === 'succeeded' ? 'succeeded' : 'failed',
    timedOut,
    report: message
      ? {
          messageId: message.id,
          subject: message.subject,
          body: capToolOutput(message.body, 'Use worker-read for the worker output.'),
          createdAt: message.created_at,
          reportPath: typeof payload.reportPath === 'string' ? payload.reportPath : null
        }
      : null,
    filesModified: !message
      ? null
      : Array.isArray(files)
        ? files.filter((file): file is string => typeof file === 'string')
        : [],
    error,
    output: { method: 'orchestration.workerRead', params: { dispatch: dispatchId } }
  }
}

// Older Run homes saved the message ID with the settlement but no observation.
function legacyReport(db: OrchestrationDb, dispatch: DispatchContextRow, state: string) {
  if (
    (state !== 'succeeded' && state !== 'failed') ||
    !db.federatedDispatches.getFederatedDispatch(dispatch.id)
  ) {
    return undefined
  }
  const receipt = parseObjectPayload(
    state === 'failed'
      ? dispatch.last_failure
      : (db.tasks.getTask(dispatch.task_id)?.result ?? null)
  )
  if (
    receipt.provenance !== 'worker_report' ||
    receipt.reportedBy !== `dispatch:${dispatch.id}` ||
    receipt.outcome !== state ||
    typeof receipt.messageId !== 'string'
  ) {
    return undefined
  }
  const first = db.inbox.getFirstRelayedReport(dispatch.id, dispatch.task_id, dispatch.run_id)
  if (
    !first ||
    first.id !== receipt.messageId ||
    first.subject !== receipt.subject ||
    first.body !== receipt.body
  ) {
    return undefined
  }
  const payload = parseObjectPayload(first.payload)
  return payload.dispatchId === dispatch.id &&
    payload.taskId === dispatch.task_id &&
    payload.outcome === state
    ? first
    : undefined
}
