import { z } from 'zod'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import {
  HelperStopOutcome,
  isHelperStopDone
} from '../../../../../shared/orchestration/workers/orchestration-worker-stop-receipt'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { runLifecycleWriteTransaction } from '../../db/lifecycle-write-transaction-runner'
import { reconcileTaskAfterDispatchInterruption } from '../../db/dispatch-context/task-dispatch-reconciliation'
import { currentRemoteAttempt } from '../../db/remote-owned/remote-placements'
import { getRemoteRunLink } from '../../db/remote-owned/remote-run-links'
import {
  deferRemoteDispatchStop,
  getRemoteDispatch,
  isRemoteDispatchTerminal,
  recordRemoteDispatchState,
  remoteResendRetryAt,
  settleRemoteDispatchStop,
  type RemoteDispatchRow
} from '../../db/remote-owned/remote-dispatch-records'

const StopReceipt = lazyZodSchema(() =>
  z.object({
    dispatchId: z.string().min(1).optional(),
    state: z.string(),
    alreadySettled: z.boolean(),
    helperStopError: z.string().optional(),
    helpers: z.array(HelperStopOutcome).optional()
  })
)

const TERMINAL_STOP_RECEIPT_STATES = new Set([
  'succeeded',
  'completed',
  'failed',
  'circuit_broken',
  'stopped',
  'abandoned'
])

type StopSettledOutcome = {
  status: 'completed' | 'failed' | 'circuit_broken'
  workerState: 'succeeded' | 'failed' | 'stopped' | 'abandoned' | null
  lastFailure: string | null
  interrupted: boolean
}

/** Proof a stop is done: the worker stopped or had already reached a terminal state, and so did every helper, unless the user kept it open. */
export function isRemoteStopProof(receipt: unknown, expectedDispatchId?: string): boolean {
  const parsed = StopReceipt.safeParse(receipt)
  return (
    parsed.success &&
    (expectedDispatchId === undefined ||
      parsed.data.dispatchId === undefined ||
      parsed.data.dispatchId === expectedDispatchId) &&
    (parsed.data.state === 'stopped' ||
      (parsed.data.alreadySettled && TERMINAL_STOP_RECEIPT_STATES.has(parsed.data.state))) &&
    parsed.data.helperStopError === undefined &&
    (parsed.data.helpers ?? []).every(isHelperStopDone)
  )
}

/** Terminal state proven by a server's stop receipt, independent of whether helper stops finished. */
function settledOutcomeFromStopReceipt(
  receipt: unknown,
  expectedDispatchId: string,
  current: RemoteDispatchRow
): StopSettledOutcome | null {
  const parsed = StopReceipt.safeParse(receipt)
  if (
    !parsed.success ||
    (parsed.data.dispatchId !== undefined && parsed.data.dispatchId !== expectedDispatchId) ||
    (parsed.data.state !== 'stopped' && !parsed.data.alreadySettled)
  ) {
    return null
  }
  switch (parsed.data.state) {
    case 'succeeded':
      return {
        status: 'completed',
        workerState: 'succeeded',
        lastFailure: current.last_failure,
        interrupted: false
      }
    case 'completed':
      return {
        status: 'completed',
        workerState: null,
        lastFailure: current.last_failure,
        interrupted: false
      }
    case 'failed':
      return {
        status: 'failed',
        workerState: 'failed',
        lastFailure: current.last_failure,
        interrupted: false
      }
    case 'circuit_broken':
      return {
        status: 'circuit_broken',
        workerState: current.worker_state === null ? null : 'failed',
        lastFailure: current.last_failure,
        interrupted: false
      }
    case 'stopped':
      return {
        status: 'failed',
        workerState: 'stopped',
        lastFailure: current.last_failure ?? 'stopped',
        interrupted: true
      }
    case 'abandoned':
      return {
        status: 'failed',
        workerState: 'abandoned',
        lastFailure: current.last_failure ?? 'abandoned',
        interrupted: true
      }
    default:
      return null
  }
}

/** Records a worker's proven settled state from its stop receipt and clears or defers stop debt atomically. */
export function recordStopProofSettlement(
  db: OrchestrationDb,
  record: RemoteDispatchRow,
  receipt: unknown,
  now: number
): boolean {
  const proofComplete = isRemoteStopProof(receipt, record.dispatch_id)
  return runLifecycleWriteTransaction(db.db, 'settle_remote_stop_proof', () => {
    const current = getRemoteDispatch(db, record.dispatch_id)
    const currentLink = getRemoteRunLink(db, record.conversation_id)
    const outcome =
      current && currentLink?.state === 'open' && !isRemoteDispatchTerminal(current)
        ? settledOutcomeFromStopReceipt(receipt, record.dispatch_id, current)
        : null
    let settledRecord = false
    if (current && outcome) {
      recordRemoteDispatchState(db, record.dispatch_id, {
        status: outcome.status,
        worker_state: outcome.workerState,
        last_failure: outcome.lastFailure,
        agent: current.agent
      })
      settledRecord = true
      // Stop receipts omit Task results and server Task status (e.g. ready after restart recovery),
      // so only interruptions reconcile the Task here; real results land via the queue item.
      if (
        outcome.interrupted &&
        !current.task_settled_here &&
        currentRemoteAttempt(db, current.task_id)?.dispatch_id === record.dispatch_id &&
        db.tasks.getTask(current.task_id)?.status === 'dispatched'
      ) {
        reconcileTaskAfterDispatchInterruption(db, current.task_id, record.dispatch_id)
      }
    }
    if (proofComplete) {
      settleRemoteDispatchStop(db, record.dispatch_id, record.stop_count)
    } else {
      deferRemoteDispatchStop(db, record, {
        answered: true,
        error: 'The server has not proven the stop yet.',
        retryAt: remoteResendRetryAt(record.stop_retries, now)
      })
    }
    return settledRecord
  })
}
