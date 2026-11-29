import type { OrchestrationDb } from '../orchestration-db'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import {
  getRemoteDispatch,
  isRemoteDispatchTerminal,
  type RemoteDispatchRow
} from './remote-dispatch-records'
import { applyRemoteWorkerState } from './remote-owned-import'
import { recordRemoteStart } from './remote-placements'
import { getOpenRemoteRunLink } from './remote-run-links'

/**
 * The server's answer to a start, recorded as recordRemoteStart does. A failed start also settles
 * here as its queue items would, so a queue that never comes home cannot hold the Task.
 */
export function recordRemoteStartAnswer(
  db: OrchestrationDb,
  params: Parameters<typeof recordRemoteStart>[1] & {
    answer: { state?: string; failedStage?: string; lastError?: string }
  }
): RemoteDispatchRow | undefined {
  return runLifecycleWriteTransaction(db.db, 'record_remote_start_answer', () => {
    const record = recordRemoteStart(db, params)
    const link = record && getOpenRemoteRunLink(db, params.conversationId)
    // Only a failed start's answer names its failed stage; an unknown outcome waits for the queue.
    const failed = params.answer.state === 'failed' && params.answer.failedStage !== undefined
    // The queue already brought this failure, or a later state, home: that stands.
    if (!failed || !record || !link || isRemoteDispatchTerminal(record)) {
      return record
    }
    applyRemoteWorkerState(db, link, {
      dispatch: {
        id: params.dispatchId,
        taskId: params.taskId,
        status: 'failed',
        workerState: 'failed',
        lastFailure: params.answer.lastError ?? '',
        agent: params.agent ?? null
      },
      task: { status: 'failed', result: null },
      correctedUnobservedPrompt: false,
      removed: null
    })
    return getRemoteDispatch(db, params.dispatchId)
  })
}
