import { RESERVE_REMOTE_PLACEMENT_SQL } from './remote-owned-schema-sql'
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
  getRemoteDispatch,
  isRemoteDispatchActive,
  isRemoteDispatchTerminal,
  markRemoteAskerProven,
  recordRemoteDispatchState,
  type RemoteDispatchRow
} from './remote-dispatch-records'
import { getOpenRemoteRunLink, type RemoteRunLinkRow } from './remote-run-links'
import {
  placementRoom,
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
 * finds its own reservation. Room starts clear the never-sent mark at the socket. `nothingSent` says no
 * earlier send under this key can have reached the server. Creates the Task (under its adopted ID)
 * when `create` is given.
 */
export function reserveRemotePlacement(
  db: OrchestrationDb,
  params: {
    link: RemoteRunLinkRow
    taskId: string
    requestKey: string
    roomOperationId?: string | null
    botWorkJson?: string | null
    create?: TaskCreation
    retryOf?: string
    retriesAttemptHere?: boolean
    /** Who is starting it, recorded as a local start records its Dispatch's creator. */
    creator: DispatchCreator
  }
): {
  placement: RemotePlacementRow
  task: TaskRow
  nothingSent: boolean
  sendAttempt: number
  beforeSend?: () => void
} {
  const reservation = runLifecycleWriteTransaction(db.db, 'reserve_remote_placement', () => {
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
      const placement = resendRemoteReservation(db, existing, params.creator, params)
      const sendAttempt = placement.send_attempt
      return {
        placement,
        task: writtenRow(db.tasks.getTask(params.taskId), `Task ${params.taskId}`),
        nothingSent: existing.never_sent_at !== null,
        sendAttempt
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
    db.db.prepare(RESERVE_REMOTE_PLACEMENT_SQL).run(
      task.id,
      link.run_id,
      link.environment_id,
      link.conversation_id,
      params.requestKey,
      task.status,
      // An attempt that ran here is not the server's, so a refusal there leaves no placement.
      retriesAttemptHere ? null : (retryOf ?? null),
      creator.creatorOrcaSessionId,
      creator.creatorPaneKey,
      creator.creatorHandle,
      creator.creatorTurnSource,
      params.roomOperationId ?? null,
      params.roomOperationId ? params.requestKey : null,
      params.botWorkJson ?? null,
      params.roomOperationId ?? null
    )
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: task.id,
      from: task.status,
      to: 'dispatched',
      projection: { result: null, completed_at: null }
    })
    return {
      placement: writtenRow(getRemotePlacement(db, task.id), `Placement of ${task.id}`),
      task: writtenRow(db.tasks.getTask(task.id), `Task ${task.id}`),
      nothingSent: true,
      sendAttempt: 1
    }
  })
  if (!placementRoom(reservation.placement)) {
    return reservation
  }
  // Leave a room launch cancellable until the current owner hands it to the socket.
  const { task_id, request_key, send_attempt } = reservation.placement
  return {
    ...reservation,
    beforeSend() {
      const result = db.db
        .prepare(`UPDATE remote_placements SET never_sent_at = NULL
        WHERE task_id = ? AND request_key = ? AND send_attempt = ? AND state = 'reserved'`)
        .run(task_id, request_key, send_attempt)
      if (!result.changes) {
        throw new OrchestrationError(
          'operation_unknown',
          'The room start was superseded or cancelled. Check the original request before retrying.'
        )
      }
    }
  }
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
    keyRetired = false,
    sendAttempt
  }: { createdByStart?: boolean; keyRetired?: boolean; sendAttempt?: number } = {}
): void {
  runLifecycleWriteTransaction(db.db, 'release_remote_placement', () => {
    const placement = getRemotePlacement(db, taskId)
    if (sendAttempt !== undefined && placement?.send_attempt !== sendAttempt) {
      return
    }
    if (placement?.state === 'reserved' && placement.request_key === requestKey) {
      // A refused retry leaves the attempt it retried as the Task's current one.
      if (placement.dispatch_id) {
        db.db
          .prepare(`UPDATE remote_placements SET state = 'accepted', request_key = ?, never_sent_at = NULL,
            room_operation_id = NULL, room_request_key = NULL, bot_work_json = NULL WHERE task_id = ?`)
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
      // Older relays accepted the receipt without restoring its room binding.
      const room = placementRoom(placement)
      if (room && placement.state === 'accepted' && placement.dispatch_id === adopted.dispatch_id) {
        db.botGroups.messages.bindBotGroupWorker(adopted.dispatch_id, room)
      }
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
    .prepare(
      `UPDATE remote_placements SET state = 'accepted', dispatch_id = ?, never_sent_at = NULL WHERE task_id = ?`
    )
    .run(record.dispatch_id, attempt.taskId)
  // The relay may be our only answer. Bind the first dispatch before routing its mail.
  const room = placementRoom(placement)
  if (placement.state === 'reserved' && room) {
    db.botGroups.messages.bindBotGroupWorker(record.dispatch_id, room)
  }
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
 * Runs an attempt's Task half here at once, as a local stop's does: blocked, so it can be retried.
 * For a stop or abandon the server did not answer, the first result stands, so a later state from
 * the server changes only this attempt's record. When it answered that the attempt ended
 * (`endedThere`), only a Task still waiting on it is blocked, and a result that comes home later
 * still settles it. False when there was nothing to settle, as when the attempt's link is closed.
 */
export function settleRemoteAttemptHere(
  db: OrchestrationDb,
  dispatchId: string,
  how: 'stopped' | 'abandoned' | { endedThere: 'failed' | 'stopped' | 'abandoned' }
): boolean {
  const settled = runLifecycleWriteTransaction(db.db, 'settle_remote_attempt_here', () => {
    const record = getRemoteDispatch(db, dispatchId)
    if (!record || !getOpenRemoteRunLink(db, record.conversation_id)) {
      return false
    }
    const current = currentRemoteAttempt(db, record.task_id)?.dispatch_id === dispatchId
    const answered = typeof how === 'object'
    if (answered) {
      if (!current || db.tasks.getTask(record.task_id)?.status !== 'dispatched') {
        return false
      }
      if (!isRemoteDispatchTerminal(record)) {
        const { endedThere } = how
        recordRemoteDispatchState(db, dispatchId, {
          status: 'failed',
          worker_state: endedThere,
          last_failure: record.last_failure ?? (endedThere === 'failed' ? null : endedThere),
          agent: record.agent
        })
      }
    } else if (how === 'abandoned' || !record.task_settled_here) {
      db.db
        .prepare('UPDATE remote_dispatches SET task_settled_here = ? WHERE dispatch_id = ?')
        .run(how === 'abandoned' ? ABANDONED_HERE : 1, dispatchId)
    }
    if (current && (answered || !record.task_settled_here)) {
      reconcileTaskAfterDispatchInterruption(db, record.task_id, dispatchId)
    }
    return true
  })
  if (settled) {
    db.crewChanges.notify()
  }
  return settled
}
