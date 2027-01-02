import type { TaskRow } from '../orchestration-records'
import type { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { taskNotFoundError } from '../../coordinator/dispatch/task-dispatch-refusal'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import {
  getActiveDispatchForTask,
  reconcileTaskAfterDispatchInterruption
} from '../dispatch-context/task-dispatch-reconciliation'
import { runLifecycleWriteTransaction } from '../lifecycle-write-transaction-runner'
import { claimTaskForStart } from '../tasks/task-start-claim'
import {
  ABANDONED_HERE,
  STOPPED_HERE,
  getRemoteDispatch,
  isRemoteDispatchActive,
  isRemoteDispatchTerminal,
  markRemoteAskerProven,
  recordRemoteDispatchState,
  type RemoteDispatchRow
} from './remote-dispatch-records'
import { getOpenRemoteRunLink, type RemoteRunLinkRow } from './remote-run-links'
import {
  getLiveRemotePlacement,
  getRemotePlacement,
  noteRemoteRunLinkPeerRun,
  resendRemoteReservation,
  resolveRemotePlacementCreator,
  retireRemotePlacement,
  type RemotePlacementRow
} from './remote-placement-hold'
import { writtenRow } from './written-row'
import { ensureRemoteDispatchRecord, type RemoteDispatchIdentity } from './remote-dispatch-identity'
import { settleRemoteStartAnswer, type RemoteStartAnswer } from './remote-start-answer'
import type { DispatchCreator } from '../dispatch-depth'

type TaskCreation = Omit<Parameters<OrchestrationDb['tasks']['createTask']>[0], 'id' | 'runId'>

/**
 * Claims the Task for a start on the link's server before the start is sent: the Task is
 * dispatched here and fenced from every other start until the server answers. A same-key retry
 * finds its own reservation and clears its never-sent mark before it sends. `nothingSent` says no
 * earlier send under this key can have reached the server. Creates the Task (under its adopted ID)
 * when `create` is given.
 */
export function reserveRemotePlacement(
  db: OrchestrationDb,
  params: {
    link: RemoteRunLinkRow
    taskId: string
    requestKey: string
    create?: TaskCreation
    retryOf?: string
    retriesAttemptHere?: boolean
    /** True when retrying a server-only follow-up Task that has no local `tasks` row. */
    remoteOnlyRetry?: boolean
    /** Who is starting it, recorded as a local start records its Dispatch's creator. */
    creator: DispatchCreator
  }
): {
  placement: RemotePlacementRow
  task: TaskRow | undefined
  nothingSent: boolean
  sendAttempt: number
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
    const existing = getRemotePlacement(db, params.taskId)
    // Only this link's own reservation answers a retry; one under a link a re-pair closed holds nothing.
    if (
      existing?.request_key === params.requestKey &&
      existing.conversation_id === link.conversation_id
    ) {
      resendRemoteReservation(db, existing, params.creator, params)
      const sendAttempt = existing.send_attempt + 1
      db.db
        .prepare('UPDATE remote_placements SET send_attempt = ? WHERE task_id = ?')
        .run(sendAttempt, params.taskId)
      const existingTask = db.tasks.getTask(params.taskId)
      return {
        placement: { ...existing, never_sent_at: null, send_attempt: sendAttempt },
        task: params.remoteOnlyRetry
          ? existingTask
          : writtenRow(existingTask, `Task ${params.taskId}`),
        nothingSent: existing.never_sent_at !== null,
        sendAttempt
      }
    }
    const task =
      db.tasks.getTask(params.taskId) ??
      (params.create
        ? db.tasks.createTask({ ...params.create, id: params.taskId, runId: link.run_id })
        : undefined)
    const { retryOf, retriesAttemptHere } = params
    if ((task && task.run_id !== link.run_id) || (!task && (!params.remoteOnlyRetry || !retryOf))) {
      throw taskNotFoundError(`Task ${params.taskId} was not found in Run ${link.run_id}.`, {
        taskId: params.taskId,
        runId: link.run_id
      })
    }
    claimTaskForStart(db, task, {
      retryOf,
      retriesAttemptHere,
      onServer: link.environment_id,
      ...(task ? {} : { remoteOnly: { taskId: params.taskId, link } })
    })
    const creator = resolveRemotePlacementCreator(db, link.run_id, params)
    db.db
      .prepare(
        `INSERT INTO remote_placements (
           task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status,
           dispatch_id, send_attempt, creator_orca_session_id, creator_pane_key, creator_handle,
           creator_turn_source
         ) VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT(task_id) DO UPDATE SET
           run_id = excluded.run_id, environment_id = excluded.environment_id,
           conversation_id = excluded.conversation_id, state = 'reserved',
           request_key = excluded.request_key, prior_task_status = excluded.prior_task_status,
           dispatch_id = excluded.dispatch_id, never_sent_at = NULL, send_attempt = 1,
           creator_orca_session_id = excluded.creator_orca_session_id,
           creator_pane_key = excluded.creator_pane_key, creator_handle = excluded.creator_handle,
           creator_turn_source = excluded.creator_turn_source, asker_unproven = 0`
      )
      .run(
        params.taskId,
        link.run_id,
        link.environment_id,
        link.conversation_id,
        params.requestKey,
        task?.status ?? 'failed',
        // An attempt that ran here is not the server's, so a refusal there leaves no placement.
        retriesAttemptHere ? null : (retryOf ?? null),
        creator.creatorOrcaSessionId,
        creator.creatorPaneKey,
        creator.creatorHandle,
        creator.creatorTurnSource
      )
    if (task) {
      transitionLifecycleWithDb(db.db, {
        entity: 'task',
        id: task.id,
        from: task.status,
        to: 'dispatched',
        projection: { result: null, completed_at: null }
      })
    }
    return {
      placement: writtenRow(getRemotePlacement(db, params.taskId), `Placement of ${params.taskId}`),
      task: task ? writtenRow(db.tasks.getTask(task.id), `Task ${task.id}`) : undefined,
      nothingSent: true,
      sendAttempt: 1
    }
  })
}

/**
 * The server said the start applied nothing, so the Task goes back to where it was and is free to
 * start again. A Task the start itself created ends failed, as a local start that fails after
 * creating its Task leaves it: others may already depend on it. `keyRetired` says a resend must
 * claim the Task anew, as nothing under the key may start there any more.
 */
export function releaseRemotePlacement(
  db: OrchestrationDb,
  taskId: string,
  requestKey: string,
  {
    createdByStart = false,
    keyRetired = false
  }: { createdByStart?: boolean; keyRetired?: boolean } = {}
): void {
  runLifecycleWriteTransaction(db.db, 'release_remote_placement', () => {
    const placement = getRemotePlacement(db, taskId)
    if (placement?.state === 'reserved' && placement.request_key === requestKey) {
      // A refused retry leaves the attempt it retried as the Task's current one.
      if (placement.dispatch_id) {
        db.db
          .prepare(
            `UPDATE remote_placements SET state = 'accepted', request_key = ? WHERE task_id = ?`
          )
          .run(keyRetired ? '' : requestKey, taskId)
      } else {
        db.db.prepare('DELETE FROM remote_placements WHERE task_id = ?').run(taskId)
      }
      const task = db.tasks.getTask(taskId)
      if (task?.status === 'dispatched') {
        const failed = createdByStart
        transitionLifecycleWithDb(db.db, {
          entity: 'task',
          id: taskId,
          from: 'dispatched',
          to: failed ? 'failed' : placement.prior_task_status,
          ...(failed ? { projection: { completed_at: new Date().toISOString() } } : {})
        })
      }
    }
  })
}

/**
 * A settled or abandoned Task gives up its reservation when no start under it can have reached the
 * server: every send failed before leaving this Orca. Any other reservation may stand for a
 * Dispatch the server created, so it keeps holding the Task and is returned. `retryOf` limits this
 * to a reservation that retries that Dispatch.
 */
export function retireNeverSentReservation(
  db: OrchestrationDb,
  taskId: string,
  retryOf?: string
): RemotePlacementRow | undefined {
  const placement = getLiveRemotePlacement(db, taskId)
  if (placement?.state !== 'reserved' || (retryOf && placement.dispatch_id !== retryOf)) {
    return undefined
  }
  if (placement.never_sent_at === null) {
    return placement
  }
  if (placement.dispatch_id) {
    releaseRemotePlacement(db, taskId, placement.request_key, { keyRetired: true })
  } else {
    retireRemotePlacement(db, taskId)
  }
  return undefined
}

export type StartedDispatch = { dispatchId: string; failure?: string; circuitBroken?: boolean }

/** The server said what became of a lost retry: the Dispatch it started, or that it never will. */
export function settleLostRemoteRetry(
  db: OrchestrationDb,
  { conversation_id: conversationId, task_id: taskId, request_key: requestKey }: RemotePlacementRow,
  outcome: StartedDispatch | 'never'
): void {
  if (outcome !== 'never') {
    recordRemoteStart(db, { conversationId, taskId, requestKey, ...outcome })
  } else {
    releaseRemotePlacement(db, taskId, requestKey, { keyRetired: true })
  }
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
  const record = runLifecycleWriteTransaction(db.db, 'record_remote_start', () => {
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
    const settled = link && adopted ? settleRemoteStartAnswer(db, link, adopted, params) : undefined
    if (settled && params.peerRunId) {
      noteRemoteRunLinkPeerRun(db, params.conversationId, params.peerRunId)
    }
    return settled
  })
  if (record) {
    db.crewChanges.notify()
  }
  return record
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
 * Records the end even for a server-only follow-up, which has no placement until its first retry.
 * For a stop or abandon the server did not answer, the first result stands, so a later state from
 * the server changes only this attempt's record. When it answered that the attempt ended
 * (`endedThere`), only a Task still waiting on it is blocked, and a result that comes home later
 * still settles it. False when there was nothing to settle, as when the attempt's link is closed.
 */
export function settleRemoteAttemptHere(
  db: OrchestrationDb,
  dispatchId: string,
  how: 'stopped' | 'abandoned' | { endedThere: 'failed' | 'stopped' | 'abandoned' },
  onQueuedStop?: (conversationId: string) => void
): boolean {
  const settled = runLifecycleWriteTransaction(db.db, 'settle_remote_attempt_here', () => {
    const record = getRemoteDispatch(
      db,
      dispatchId,
      onQueuedStop ? 'withLatestOnOpenLink' : 'latestOnOpenLink'
    )
    if (!record) {
      return false
    }
    const terminal = isRemoteDispatchTerminal(record)
    if (onQueuedStop) {
      if (how === 'stopped' && terminal && record.stop_owed === 1 && record.latest_dispatch_id) {
        onQueuedStop(record.conversation_id)
      }
      if (record.latest_dispatch_id !== dispatchId) {
        return false
      }
    }
    const task = db.tasks.getTask(record.task_id)
    if (terminal && task?.status !== 'dispatched') {
      return false
    }
    if (
      (task || getLiveRemotePlacement(db, record.task_id)) &&
      currentRemoteAttempt(db, record.task_id)?.dispatch_id !== dispatchId
    ) {
      return false
    }
    const answered = typeof how === 'object'
    const end = answered ? how.endedThere : how
    if (answered && !terminal) {
      recordRemoteDispatchState(db, dispatchId, {
        status: 'failed',
        worker_state: end,
        last_failure: record.last_failure ?? (end === 'failed' ? null : end),
        agent: record.agent
      })
    }
    if (
      (!answered || !task) &&
      (end === 'abandoned' || (end === 'stopped' && !record.task_settled_here))
    ) {
      db.db
        .prepare('UPDATE remote_dispatches SET task_settled_here = ? WHERE dispatch_id = ?')
        .run(end === 'abandoned' ? ABANDONED_HERE : STOPPED_HERE, dispatchId)
    }
    if (task?.status === 'dispatched' && (terminal || answered || !record.task_settled_here)) {
      reconcileTaskAfterDispatchInterruption(db, record.task_id, dispatchId)
    }
    return true
  })
  if (settled) {
    db.crewChanges.notify()
  }
  return settled
}
