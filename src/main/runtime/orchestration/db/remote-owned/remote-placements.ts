import {
  remotePlacementReservationValues,
  type RemotePlacementReservation
} from './remote-placement-reservation'
import type { TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { taskNotFoundError } from '../../coordinator/dispatch/task-dispatch-refusal'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction,
  transitionLifecycleWithDb
} from '../lifecycle-transition'
import {
  getActiveDispatchForTask,
  reconcileTaskAfterDispatchInterruption
} from '../dispatch-context/task-dispatch-reconciliation'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { claimTaskForStart } from '../tasks/task-start-claim'
import {
  ABANDONED_HERE,
  getRemoteDispatch,
  isRemoteDispatchActive,
  isRemoteDispatchTerminal,
  markRemoteAskerProven,
  type RemoteDispatchRow
} from './remote-dispatch-records'
import { getOpenRemoteRunLink, type RemoteRunLinkRow } from './remote-run-links'
import {
  claimRemotePlacementSend,
  getLiveRemotePlacement,
  getRemotePlacement,
  noteRemoteRunLinkPeerRun,
  resendRemoteReservation,
  resolveRemotePlacementCreator,
  retireRemotePlacement,
  type RemotePlacementSend,
  type RemotePlacementRow
} from './remote-placement-hold'
import { writtenRow } from './written-row'
import { ensureRemoteDispatchRecord, type RemoteDispatchIdentity } from './remote-dispatch-identity'
import { settleRemoteStartAnswer, type RemoteStartAnswer } from './remote-start-answer'

/**
 * Claims the Task for a start on the link's server before the start is sent: the Task is
 * dispatched here and fenced from every other start until the server answers. A same-key retry
 * finds its own reservation and clears its never-sent mark before it sends. `nothingSent` says no
 * earlier send under this key can have reached the server. Creates the Task (under its adopted ID)
 * when `create` is given.
 */
export function reserveRemotePlacement(
  db: OrchestrationDb,
  params: RemotePlacementReservation
): {
  placement: RemotePlacementRow
  task: TaskRow
  nothingSent: boolean
  sendAttempt: number
  claimSend: () => void
} {
  return runLifecycleWriteTransaction(db.db, 'reserve_remote_placement', () => {
    const link = getOpenRemoteRunLink(db, params.link.conversation_id)
    if (!link) {
      throw new OrchestrationError(
        'run_not_found',
        `Run ${params.link.run_id} was reset while this start was waiting. No effects were applied.`,
        { effectsApplied: false }
      )
    }
    const sendOf = (sendAttempt: number) => ({
      sendAttempt,
      claimSend: () =>
        claimRemotePlacementSend(db, {
          taskId: params.taskId,
          requestKey: params.requestKey,
          conversationId: link.conversation_id,
          sendAttempt
        })
    })
    const existing = getRemotePlacement(db, params.taskId)
    // Only this link's own reservation answers a retry; one under a link a re-pair closed holds nothing.
    if (
      existing?.request_key === params.requestKey &&
      existing.conversation_id === link.conversation_id
    ) {
      const sendAttempt = resendRemoteReservation(db, existing, params.creator, params)
      return {
        placement: { ...existing, never_sent_at: null, send_attempt: sendAttempt },
        task: writtenRow(db.tasks.getTask(params.taskId), `Task ${params.taskId}`),
        nothingSent: existing.never_sent_at !== null,
        ...sendOf(sendAttempt)
      }
    }
    const task =
      db.tasks.getTask(params.taskId) ??
      (params.create
        ? db.tasks.createTask({ ...params.create, id: params.taskId, runId: link.run_id })
        : undefined)
    if (!task || task.run_id !== link.run_id) {
      throw taskNotFoundError(`Task ${params.taskId} was not found in Run ${link.run_id}.`, {
        taskId: params.taskId,
        runId: link.run_id
      })
    }
    const { retryOf, retriesAttemptHere } = params
    claimTaskForStart(db, task, { retryOf, retriesAttemptHere, onServer: link.environment_id })
    const creator = resolveRemotePlacementCreator(db, link.run_id, params)
    db.db
      .prepare(
        `INSERT INTO remote_placements (
           task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status,
           dispatch_id, send_attempt, creator_orca_session_id, creator_pane_key, creator_handle,
           creator_turn_source
         ) VALUES (?1, ?2, ?3, ?4, 'reserved', ?5, ?6, ?7,
           -- A request sent again after its release continues its own numbering.
           (SELECT COALESCE(MAX(send_attempt), 0) + 1 FROM remote_placement_send_attempts
             WHERE task_id = ?1 AND conversation_id = ?4 AND request_key = ?5),
           ?8, ?9, ?10, ?11)
         ON CONFLICT(task_id) DO UPDATE SET
           run_id = excluded.run_id, environment_id = excluded.environment_id,
           conversation_id = excluded.conversation_id, state = 'reserved',
           request_key = excluded.request_key, prior_task_status = excluded.prior_task_status,
           dispatch_id = excluded.dispatch_id, never_sent_at = NULL,
           send_attempt = excluded.send_attempt,
           creator_orca_session_id = excluded.creator_orca_session_id,
           creator_pane_key = excluded.creator_pane_key, creator_handle = excluded.creator_handle,
           creator_turn_source = excluded.creator_turn_source, asker_unproven = 0`
      )
      .run(...remotePlacementReservationValues(params, task, link, creator))
    const placement = writtenRow(getRemotePlacement(db, task.id), `Placement of ${task.id}`)
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: task.id,
      from: task.status,
      to: 'dispatched',
      projection: { result: null, completed_at: null }
    })
    return {
      placement,
      task: writtenRow(db.tasks.getTask(task.id), `Task ${task.id}`),
      nothingSent: true,
      ...sendOf(placement.send_attempt)
    }
  })
}

/**
 * This send can start nothing: the server refused it, or it never left. The Task is freed once no
 * other send of the request may have reached the server. A Task the start itself created ends
 * failed, as a local start that fails after creating its Task leaves it.
 */
export function releaseRemotePlacement(
  db: OrchestrationDb,
  send: RemotePlacementSend,
  { createdByStart = false }: { createdByStart?: boolean } = {}
): void {
  const { taskId, requestKey, conversationId, sendAttempt } = send
  runLifecycleWriteTransaction(db.db, 'release_remote_placement', () => {
    db.db
      .prepare(
        `UPDATE remote_placement_send_attempts
         SET state = 'refused', refused_at = COALESCE(refused_at, ?)
         WHERE task_id = ? AND conversation_id = ? AND request_key = ? AND send_attempt = ?`
      )
      .run(Date.now(), taskId, conversationId, requestKey, sendAttempt)
    const placement = getRemotePlacement(db, taskId)
    if (
      placement?.state !== 'reserved' ||
      placement.request_key !== requestKey ||
      placement.conversation_id !== conversationId
    ) {
      return
    }
    // The newest send may still be on its way out, and any sent one may have started a worker.
    const unresolved = db.db
      .prepare(
        `SELECT 1 FROM remote_placement_send_attempts
         WHERE task_id = ?1 AND conversation_id = ?2 AND request_key = ?3
           AND (state = 'sent' OR (send_attempt = ?4 AND state <> 'refused')) LIMIT 1`
      )
      .get(taskId, conversationId, requestKey, placement.send_attempt)
    if (unresolved) {
      return
    }
    // A refused retry leaves the attempt it retried as the Task's current one.
    if (placement.dispatch_id) {
      db.db.prepare(`UPDATE remote_placements SET state = 'accepted' WHERE task_id = ?`).run(taskId)
    } else {
      retireRemotePlacement(db, taskId)
    }
    if (db.tasks.getTask(taskId)?.status === 'dispatched') {
      transitionLifecycleWithDb(db.db, {
        entity: 'task',
        id: taskId,
        from: 'dispatched',
        to: createdByStart ? 'failed' : placement.prior_task_status,
        ...(createdByStart ? { projection: { completed_at: new Date().toISOString() } } : {})
      })
    }
  })
}

/**
 * The server confirmed it runs `dispatchId` for the Task (launch, then record). Recorded only while
 * the link is still open and the Task is still placed there, so a late answer after a reset records
 * nothing. Identity only, unless the answer proves the start failed there: then its attempt settles
 * here too, in this one transaction, as its queue would.
 */
export function recordRemoteStart(
  db: OrchestrationDb,
  params: RemoteStartAnswer & {
    conversationId: string
    dispatchId: string
    requestKey: string
    /** The workspace the server's answer says the start created. */
    worktreeId?: string | null
  }
): RemoteDispatchRow | undefined {
  const transaction = beginLifecycleWriteTransaction(db.db, 'record_remote_start')
  try {
    const link = getOpenRemoteRunLink(db, params.conversationId)
    const placement = getRemotePlacement(db, params.taskId)
    const ours =
      placement?.conversation_id === params.conversationId &&
      (placement.request_key === params.requestKey || placement.dispatch_id === params.dispatchId)
    const adopted = link && ours ? adoptRemoteAttempt(db, link, params) : undefined
    // This Orca's own receipt of the start it sent: its asker is the attempt's, as a local creator.
    if (adopted && placement?.request_key === params.requestKey && !placement.asker_unproven) {
      markRemoteAskerProven(db, adopted.dispatch_id, placement)
    }
    const record = link && adopted ? settleRemoteStartAnswer(db, link, adopted, params) : undefined
    if (record && params.peerRunId) {
      noteRemoteRunLinkPeerRun(db, params.conversationId, params.peerRunId)
    }
    commitLifecycleWriteTransaction(db.db, transaction)
    if (record) {
      db.crewChanges.notify()
    }
    return record
  } catch (error) {
    rollbackLifecycleWriteTransaction(db.db, transaction)
    throw error
  }
}

/**
 * A Dispatch the server started for a Task placed through this link becomes the Task's current
 * attempt. Called inside its caller's transaction, after the caller re-read the link as open.
 */
export function adoptRemoteAttempt(
  db: OrchestrationDb,
  link: RemoteRunLinkRow,
  attempt: RemoteDispatchIdentity
): RemoteDispatchRow {
  const known = getRemoteDispatch(db, attempt.dispatchId)
  const record = ensureRemoteDispatchRecord(db, link, attempt, known)
  const placement = getRemotePlacement(db, attempt.taskId)
  if (
    placement?.conversation_id !== link.conversation_id ||
    placement.dispatch_id === record.dispatch_id
  ) {
    return record
  }
  if (known) {
    // A Dispatch this Orca already knew predates the placement's attempt or reservation; only a new one is its answer.
    return record
  }
  db.db
    .prepare(`UPDATE remote_placements SET state = 'accepted', dispatch_id = ? WHERE task_id = ?`)
    .run(record.dispatch_id, attempt.taskId)
  const task = db.tasks.getTask(attempt.taskId)
  // A retry the server started reopens the Task here, as a local retry's claim does.
  if (task && task.status !== 'dispatched' && isRemoteDispatchActive(record)) {
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: task.id,
      from: task.status,
      to: 'dispatched',
      projection: { result: null, completed_at: null }
    })
  }
  return record
}

/**
 * The attempt whose result the Task takes: the Dispatch its placement holds, unless the Task has
 * since been started here, where a local Dispatch speaks for it.
 */
export function currentRemoteAttempt(
  db: OrchestrationDb,
  taskId: string
): RemoteDispatchRow | undefined {
  const placement = getLiveRemotePlacement(db, taskId)
  if (
    placement?.state !== 'accepted' ||
    !placement.dispatch_id ||
    getActiveDispatchForTask(db, taskId)
  ) {
    return undefined
  }
  return getRemoteDispatch(db, placement.dispatch_id)
}

/**
 * How a Task's placement on a server holds it, for the guards a local Dispatch would trip: a
 * reservation holds it as a starting worker; an accepted attempt as its Dispatch and worker do.
 */
export function remoteHoldOnTask(
  db: OrchestrationDb,
  taskId: string
): { dispatchId: string | null; active: boolean; liveWorker: boolean } | undefined {
  const placement = getLiveRemotePlacement(db, taskId)
  if (!placement) {
    return undefined
  }
  if (placement.state === 'reserved') {
    return { dispatchId: placement.dispatch_id, active: true, liveWorker: true }
  }
  const attempt = currentRemoteAttempt(db, taskId)
  if (!attempt || attempt.task_settled_here) {
    return undefined
  }
  // The server owns the Task until its result has come home: a finished worker whose Task here is
  // still dispatched holds it just as a running one does.
  const held =
    !isRemoteDispatchTerminal(attempt) || db.tasks.getTask(taskId)?.status === 'dispatched'
  return held ? { dispatchId: attempt.dispatch_id, active: true, liveWorker: true } : undefined
}

/**
 * A stop or abandon the server did not answer: the Task half runs here at once, as a local stop's
 * does (blocked, so it can be retried), while the stop stays owed. The first result stands, so a
 * later state from the server changes only this attempt's record.
 */
export function settleRemoteAttemptHere(
  db: OrchestrationDb,
  dispatchId: string,
  how: 'stopped' | 'abandoned'
): void {
  const settled = runLifecycleWriteTransaction(db.db, 'settle_remote_attempt_here', () => {
    const record = getRemoteDispatch(db, dispatchId)
    if (record) {
      if (how === 'abandoned' || !record.task_settled_here) {
        db.db
          .prepare('UPDATE remote_dispatches SET task_settled_here = ? WHERE dispatch_id = ?')
          .run(how === 'abandoned' ? ABANDONED_HERE : 1, dispatchId)
      }
      if (
        !record.task_settled_here &&
        currentRemoteAttempt(db, record.task_id)?.dispatch_id === dispatchId
      ) {
        reconcileTaskAfterDispatchInterruption(db, record.task_id, dispatchId)
      }
    }
    return record
  })
  if (settled) {
    db.crewChanges.notify()
  }
}
