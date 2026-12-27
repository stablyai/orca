import type { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import type { RemoteRunLinkRow } from './remote-run-links'
import {
  isRemoteDispatchTerminal,
  recordRemoteDispatchState,
  type RemoteDispatchRow
} from './remote-dispatch-records'

/** `task_settled_here` for a Task settled from the server's own failed-start answer: only the
 *  server's unobserved-prompt correction may still change it. */
export const ANSWERED_HERE = 3

/** What a server's answer to a start says, for the Task this Orca placed there. */
export type RemoteStartAnswer = {
  taskId: string
  peerRunId?: string
  /** The Task the answer names, which must be `taskId`. */
  answeredTaskId?: string
  agent?: string | null
  /** A failed start's error, when the answer proves the start failed. */
  failure?: string
  /** True when the failed start tripped the server's dispatch circuit breaker. */
  circuitBroken?: boolean
}

/**
 * The rest of a start's answer, inside recordRemoteStart's transaction once it adopted the Dispatch.
 * An answer for another Run or Task confirms nothing, so it is refused and rolls the adoption back.
 * A failed start's answer is the server's word too, so its attempt settles here as its queue would,
 * even if that queue never comes home.
 */
export function settleRemoteStartAnswer(
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  adopted: RemoteDispatchRow,
  params: RemoteStartAnswer
): RemoteDispatchRow {
  const otherRun = params.peerRunId && link.peer_run_id && params.peerRunId !== link.peer_run_id
  if (otherRun || (params.answeredTaskId && params.answeredTaskId !== params.taskId)) {
    throw new OrchestrationError(
      'invalid_argument',
      `The server answered for ${otherRun ? `Run ${params.peerRunId}` : `Task ${params.answeredTaskId}`}, not the one this Orca placed there, so its answer confirms nothing here.`
    )
  }
  if (params.failure === undefined) {
    return adopted
  }
  const failure = params.failure
  // A terminal state the queue already brought is as new as this answer, or newer: it stands.
  const record = isRemoteDispatchTerminal(adopted)
    ? adopted
    : recordRemoteDispatchState(db, adopted.dispatch_id, {
        status: params.circuitBroken ? 'circuit_broken' : 'failed',
        worker_state: 'failed',
        last_failure: failure,
        agent: params.agent ?? null
      })
  // The queue's Task half, for a Task still dispatched to this attempt: one settled or blocked
  // here, or since started again, keeps that. Marked answered, so the queue's copy of this result
  // cannot settle it again over a later edit here.
  if (record.task_settled_here || db.tasks.getTask(params.taskId)?.status !== 'dispatched') {
    return record
  }
  const settled = db.workerReports.settleRemoteAttemptResult({
    taskId: params.taskId,
    dispatchId: record.dispatch_id,
    outcome: 'failed',
    result: failure,
    correctedUnobservedPrompt: false
  })
  if (settled.action !== 'settled') {
    return record
  }
  db.db
    .prepare('UPDATE remote_dispatches SET task_settled_here = ? WHERE dispatch_id = ?')
    .run(ANSWERED_HERE, record.dispatch_id)
  return { ...record, task_settled_here: ANSWERED_HERE }
}
