import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import {
  isRemoteDispatchTerminal,
  recordRemoteDispatchState,
  type RemoteDispatchRow
} from './remote-dispatch-records'
import { recordRemoteStart } from './remote-placements'

/**
 * The server's answer to a start, recorded as recordRemoteStart does. A failed start's answer is
 * the server's word too, so its attempt settles here even if its queue items never come home.
 */
export function recordRemoteStartAnswer(
  db: OrchestrationDb,
  params: Parameters<typeof recordRemoteStart>[1] & {
    answer: { state?: string; failedStage?: string; lastError?: string }
  }
): RemoteDispatchRow | undefined {
  return runLifecycleWriteTransaction(db.db, 'record_remote_start_answer', () => {
    let record = recordRemoteStart(db, params)
    // Only a failed start's answer names its failed stage; an unknown outcome waits for the queue.
    if (!record || params.answer.state !== 'failed' || params.answer.failedStage === undefined) {
      return record
    }
    const failure = params.answer.lastError ?? ''
    // A terminal state the queue already brought is as new as this answer, or newer: it stands.
    if (!isRemoteDispatchTerminal(record)) {
      record = recordRemoteDispatchState(db, record.dispatch_id, {
        status: 'failed',
        worker_state: 'failed',
        last_failure: failure,
        agent: params.agent ?? null
      })
    }
    // The queue's Task half, for a Task still dispatched to this attempt: one settled or blocked
    // here, or since started again, keeps that. A Task cannot be blocked before its Dispatch is
    // seen here: while the start is pending, its reservation holds the Task.
    if (!record.task_settled_here && db.getTask(params.taskId)?.status === 'dispatched') {
      db.settleRemoteAttemptResult({
        taskId: params.taskId,
        dispatchId: record.dispatch_id,
        outcome: 'failed',
        result: failure,
        correctedUnobservedPrompt: false
      })
    }
    return record
  })
}
