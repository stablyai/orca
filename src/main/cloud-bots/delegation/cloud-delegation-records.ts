// The local record of a personal delegation (DESIGN 4.4.7): reserved before the PUT, accepted on its
// receipt, settled once from Sandbox Control's stored outcome. The Task is held through a
// peer_kind 'cloud' placement and Dispatch, so every guard a paired-server attempt trips, this trips.
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { TaskRow, TaskStatus } from '../../runtime/orchestration/db/orchestration-records'
import { runLifecycleWriteTransaction } from '../../runtime/orchestration/db/lifecycle-write-transaction-runner'
import { transitionLifecycleWithDb } from '../../runtime/orchestration/db/lifecycle-transition'
import { claimTaskForStart } from '../../runtime/orchestration/db/tasks/task-start-claim'
import { taskNotFoundError } from '../../runtime/orchestration/coordinator/dispatch/task-dispatch-refusal'
import {
  getRemoteDispatch,
  recordRemoteDispatchState
} from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import { writtenRow } from '../../runtime/orchestration/db/remote-owned/written-row'
import type { DelegationAttempt } from '../../../shared/cloud-bots/bot-delegation-wire'
import { ensureCloudDelegationSchema } from './cloud-delegation-schema'
import {
  CLOUD_DELEGATION_ENVIRONMENT_ID,
  cloudDelegationConversationId
} from './cloud-delegation-ids'

export type CloudDelegationState = 'reserving' | 'accepted' | 'settled'

export type CloudDelegationRow = {
  dispatch_id: string
  attempt_id: string
  run_id: string
  task_id: string
  consumer_generation: number
  account: string
  consumer: string
  request: string
  state: CloudDelegationState
  attempt_state: string | null
  last_attempt: string | null
  consume_owed: number
  consumed_at: string | null
  cancel_owed: number
  cancel_reason: string | null
  retries: number
  retry_at: number | null
  last_error: string | null
  created_at: string
  updated_at: string
}

export function getCloudDelegation(
  db: OrchestrationDb,
  dispatchId: string
): CloudDelegationRow | undefined {
  ensureCloudDelegationSchema(db.db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  return db.db.prepare('SELECT * FROM cloud_delegations WHERE dispatch_id = ?').get(dispatchId) as
    | CloudDelegationRow
    | undefined
}

/** Rows that still owe Sandbox Control a call: a PUT, a consume or a cancel. Oldest first. */
export function listOpenCloudDelegations(db: OrchestrationDb): CloudDelegationRow[] {
  ensureCloudDelegationSchema(db.db)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SELECT * over this table returns exactly its row shape.
  return db.db
    .prepare(
      `SELECT * FROM cloud_delegations
       WHERE state <> 'settled' OR consume_owed = 1 OR cancel_owed = 1 ORDER BY rowid`
    )
    .all() as CloudDelegationRow[]
}

type TaskCreation = Omit<Parameters<OrchestrationDb['createTask']>[0], 'id' | 'runId'>

export type CloudDelegationReservation = {
  runId: string
  taskId: string
  dispatchId: string
  attemptId: string
  requestKey: string
  consumer: string
  consumerGeneration: number
  account: string
  /** The PUT body (JSON), stored so a crash before its answer replays exactly it. */
  request: string
  agent: string
  create?: TaskCreation
  retryOf?: string
}

/**
 * Step 1 of 4.4.7, in one local transaction: the Task is claimed and dispatched, and the cloud
 * placement, Dispatch and delegation row are written, before anything is sent. A same-key retry
 * finds its own reservation and changes nothing.
 */
export function reserveCloudDelegation(
  db: OrchestrationDb,
  params: CloudDelegationReservation
): { row: CloudDelegationRow; task: TaskRow; reserved: boolean } {
  ensureCloudDelegationSchema(db.db)
  return runLifecycleWriteTransaction(db.db, 'reserve_cloud_delegation', () => {
    const existing = getCloudDelegation(db, params.dispatchId)
    if (existing) {
      return {
        row: existing,
        task: writtenRow(db.getTask(existing.task_id), `Task ${existing.task_id}`),
        reserved: false
      }
    }
    const task =
      db.getTask(params.taskId) ??
      (params.create
        ? db.createTask({ ...params.create, id: params.taskId, runId: params.runId })
        : undefined)
    if (!task || task.run_id !== params.runId) {
      throw taskNotFoundError(`Task ${params.taskId} was not found in Run ${params.runId}.`, {
        taskId: params.taskId,
        runId: params.runId
      })
    }
    claimTaskForStart(db, task, {
      retryOf: params.retryOf,
      onServer: CLOUD_DELEGATION_ENVIRONMENT_ID
    })
    const conversationId = cloudDelegationConversationId(params.runId)
    db.db
      .prepare(
        `INSERT INTO remote_placements (
           task_id, run_id, environment_id, conversation_id, state, request_key, prior_task_status,
           dispatch_id, peer_kind
         ) VALUES (?, ?, ?, ?, 'accepted', ?, ?, ?, 'cloud')
         ON CONFLICT(task_id) DO UPDATE SET
           run_id = excluded.run_id, environment_id = excluded.environment_id,
           conversation_id = excluded.conversation_id, state = 'accepted',
           request_key = excluded.request_key, prior_task_status = excluded.prior_task_status,
           dispatch_id = excluded.dispatch_id, never_sent_at = NULL, peer_kind = 'cloud'`
      )
      .run(
        task.id,
        params.runId,
        CLOUD_DELEGATION_ENVIRONMENT_ID,
        conversationId,
        params.requestKey,
        task.status,
        params.dispatchId
      )
    transitionLifecycleWithDb(db.db, {
      entity: 'task',
      id: task.id,
      from: task.status,
      to: 'dispatched',
      projection: { result: null, completed_at: null }
    })
    db.db
      .prepare(
        `INSERT INTO remote_dispatches (
           dispatch_id, conversation_id, run_id, environment_id, task_id, agent, status,
           worker_state, peer_kind
         ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'reserving', 'cloud')`
      )
      .run(
        params.dispatchId,
        conversationId,
        params.runId,
        CLOUD_DELEGATION_ENVIRONMENT_ID,
        task.id,
        params.agent
      )
    db.db
      .prepare(
        `INSERT INTO cloud_delegations (
           dispatch_id, attempt_id, run_id, task_id, consumer_generation, account, consumer,
           request, state
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserving')`
      )
      .run(
        params.dispatchId,
        params.attemptId,
        params.runId,
        task.id,
        params.consumerGeneration,
        params.account,
        params.consumer,
        params.request
      )
    return {
      row: writtenRow(getCloudDelegation(db, params.dispatchId), `Delegation ${params.dispatchId}`),
      task: writtenRow(db.getTask(task.id), `Task ${task.id}`),
      reserved: true
    }
  })
}

/**
 * Sandbox Control refused the PUT, so nothing runs there: the reservation is undone and the Task
 * goes back to where it was. A Task the start itself created ends failed, as a local start leaves it.
 */
export function releaseRefusedCloudDelegation(
  db: OrchestrationDb,
  dispatchId: string,
  { createdByStart }: { createdByStart: boolean }
): void {
  runLifecycleWriteTransaction(db.db, 'release_cloud_delegation', () => {
    const row = getCloudDelegation(db, dispatchId)
    if (!row || row.state !== 'reserving') {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one TEXT column by primary key.
    const placement = db.db
      .prepare(
        `SELECT prior_task_status FROM remote_placements WHERE task_id = ? AND dispatch_id = ?`
      )
      .get(row.task_id, dispatchId) as { prior_task_status: TaskStatus } | undefined
    db.db
      .prepare('DELETE FROM remote_placements WHERE task_id = ? AND dispatch_id = ?')
      .run(row.task_id, dispatchId)
    db.db.prepare('DELETE FROM remote_dispatches WHERE dispatch_id = ?').run(dispatchId)
    db.db.prepare('DELETE FROM cloud_delegations WHERE dispatch_id = ?').run(dispatchId)
    const task = db.getTask(row.task_id)
    if (task?.status === 'dispatched') {
      transitionLifecycleWithDb(db.db, {
        entity: 'task',
        id: task.id,
        from: 'dispatched',
        to: createdByStart ? 'failed' : (placement?.prior_task_status ?? 'ready'),
        ...(createdByStart ? { projection: { completed_at: new Date().toISOString() } } : {})
      })
    }
  })
}

/** What this Orca's Dispatch says for Sandbox Control's attempt state. */
export function dispatchStateForAttempt(state: string): { status: string; worker_state: string } {
  switch (state) {
    case 'succeeded':
      return { status: 'completed', worker_state: 'succeeded' }
    case 'cancelled':
      return { status: 'failed', worker_state: 'stopped' }
    case 'failed':
    case 'timed_out':
    case 'lost':
      return { status: 'failed', worker_state: 'failed' }
    case 'accepted':
    case 'provisioning':
    case 'running':
    case 'reporting':
      return { status: 'dispatched', worker_state: state }
    default:
      // A state this build doesn't know is still in flight: the settle waits for one it does.
      return { status: 'dispatched', worker_state: 'running' }
  }
}

/** Records Sandbox Control's latest word on the attempt; the first receipt moves it to accepted. */
export function recordCloudDelegationAttempt(
  db: OrchestrationDb,
  dispatchId: string,
  attempt: DelegationAttempt
): void {
  runLifecycleWriteTransaction(db.db, 'record_cloud_delegation', () => {
    const row = getCloudDelegation(db, dispatchId)
    if (!row) {
      return
    }
    db.db
      .prepare(
        `UPDATE cloud_delegations SET
           state = CASE WHEN state = 'reserving' THEN 'accepted' ELSE state END,
           attempt_state = ?, last_attempt = ?, retries = 0, retry_at = NULL, last_error = NULL,
           updated_at = datetime('now')
         WHERE dispatch_id = ?`
      )
      .run(attempt.state, JSON.stringify(attempt), dispatchId)
    if (row.state !== 'settled' && getRemoteDispatch(db, dispatchId)) {
      recordRemoteDispatchState(db, dispatchId, {
        ...dispatchStateForAttempt(attempt.state),
        last_failure: attempt.failure
          ? `${attempt.failure.code}: ${attempt.failure.message}`
          : null,
        agent: null
      })
    }
  })
}

/** A send that got no usable answer: the next try waits, doubling to a minute. */
export function deferCloudDelegation(
  db: OrchestrationDb,
  dispatchId: string,
  error: string,
  now: number
): void {
  ensureCloudDelegationSchema(db.db)
  db.db
    .prepare(
      `UPDATE cloud_delegations SET
         retries = retries + 1,
         retry_at = ? + MIN(60000, 2000 * (1 << MIN(retries, 5))),
         last_error = ?, updated_at = datetime('now')
       WHERE dispatch_id = ?`
    )
    .run(now, error.slice(0, 500), dispatchId)
}

export function markCloudDelegationConsumed(db: OrchestrationDb, dispatchId: string): void {
  ensureCloudDelegationSchema(db.db)
  db.db
    .prepare(
      `UPDATE cloud_delegations SET consume_owed = 0, consumed_at = datetime('now'),
         retries = 0, retry_at = NULL, last_error = NULL, updated_at = datetime('now')
       WHERE dispatch_id = ? AND consume_owed = 1`
    )
    .run(dispatchId)
}

export function oweCloudDelegationCancel(
  db: OrchestrationDb,
  dispatchId: string,
  reason: string
): CloudDelegationRow | undefined {
  ensureCloudDelegationSchema(db.db)
  db.db
    .prepare(
      `UPDATE cloud_delegations SET cancel_owed = 1, cancel_reason = ?, updated_at = datetime('now')
       WHERE dispatch_id = ? AND state <> 'settled'`
    )
    .run(reason.slice(0, 200), dispatchId)
  return getCloudDelegation(db, dispatchId)
}

export function markCloudDelegationCancelSent(db: OrchestrationDb, dispatchId: string): void {
  ensureCloudDelegationSchema(db.db)
  db.db
    .prepare(
      `UPDATE cloud_delegations SET cancel_owed = 0, updated_at = datetime('now') WHERE dispatch_id = ?`
    )
    .run(dispatchId)
}
