import type { WorkerDispatchRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { recordFailedStartDispatchIdentity } from '../worker-terminal/failed-start-dispatch-identity'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from '../dispatch-context/dispatch-circuit-breaker'
import { mergeWorkerLaunchObservation } from '../../workers/launch/worker-launch-observation'
import { WORKER_DISPATCH_COLUMN_LIST } from '../row-column-lists'
import { resumeTaskBlockedByUnknownStart } from '../dispatch-context/task-dispatch-reconciliation'

export function retainWorkerLaunchObservation(
  this: OrchestrationDb,
  dispatchId: string,
  observation: unknown
): void {
  updateWorkerObservation(this, dispatchId, (json) =>
    mergeWorkerLaunchObservation(json, observation)
  )
}

export function updateWorkerObservation(
  db: OrchestrationDb,
  dispatchId: string,
  merge: (json: string) => string
): void {
  const worker = db.getWorkerDispatch(dispatchId)
  if (!worker) {
    return
  }
  const options = merge(worker.start_options)
  if (options === worker.start_options) {
    return
  }
  db.db.exec('BEGIN IMMEDIATE')
  try {
    const result = db.db
      .prepare(
        'UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ? AND start_options = ?'
      )
      .run(options, dispatchId, worker.start_options)
    if (result.changes) {
      db.workerDockSources?.changedDispatch(dispatchId)
    }
    db.db.exec('COMMIT')
  } catch (error) {
    db.db.exec('ROLLBACK')
    throw error
  }
}

/** `from: 'start_unknown'` is a start whose turn was seen only later: it lifts the block that put on its Task. */
export function markWorkerDispatchReady(
  this: OrchestrationDb,
  dispatchId: string,
  effects?: unknown[],
  from: 'starting' | 'start_unknown' = 'starting'
): WorkerDispatchRow {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const dispatch = this.getDispatchContextById(dispatchId)
    const worker = this.getWorkerDispatch(dispatchId)
    if (!dispatch || dispatch.status !== 'pending' || worker?.state !== from) {
      throw new OrchestrationError('dispatch_inactive', `Dispatch ${dispatchId} is not ${from}.`)
    }
    transitionLifecycleWithDb(this.db, {
      entity: 'dispatch',
      id: dispatchId,
      from: 'pending',
      to: 'dispatched'
    })
    transitionLifecycleWithDb(this.db, {
      entity: 'worker',
      id: dispatchId,
      from,
      to: 'ready',
      projection: {
        stage: 'input_accepted',
        ...(from === 'start_unknown' ? { last_error: null } : {}),
        effects: effects ? JSON.stringify(effects) : worker.effects
      }
    })
    if (from === 'start_unknown') {
      resumeTaskBlockedByUnknownStart(this, dispatch.task_id)
    }
    this.db.exec('COMMIT')
    return this.getWorkerDispatch(dispatchId) as WorkerDispatchRow
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function failWorkerStart(
  this: OrchestrationDb,
  dispatchId: string,
  stage: string,
  reason: string
): WorkerDispatchRow {
  const ownsTransaction = !this.db.isTransaction
  if (ownsTransaction) {
    this.db.exec('BEGIN IMMEDIATE')
  }
  try {
    const dispatch = this.getDispatchContextById(dispatchId)
    const worker = this.getWorkerDispatch(dispatchId)
    if (!dispatch || !worker || worker.state !== 'starting') {
      throw new OrchestrationError('dispatch_inactive', `Dispatch ${dispatchId} is not starting.`)
    }
    const now = new Date().toISOString()
    // A start that never ran counts toward the breaker, or a retry loop of failed starts never ends.
    const failureCount = dispatch.failure_count + 1
    transitionLifecycleWithDb(this.db, {
      entity: 'dispatch',
      id: dispatchId,
      from: dispatch.status,
      to: failureCount >= DISPATCH_CIRCUIT_BREAK_FAILURES ? 'circuit_broken' : 'failed',
      projection: {
        failure_count: failureCount,
        last_failure: reason,
        completed_at: now,
        capability_revoked_at: dispatch.capability_revoked_at ?? now
      }
    })
    transitionLifecycleWithDb(this.db, {
      entity: 'worker',
      id: dispatchId,
      from: 'starting',
      to: 'failed',
      projection: { stage, last_error: reason, updated_at: now }
    })
    const hasActiveDispatch = Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM dispatch_contexts
           WHERE task_id = ? AND status IN ('pending', 'dispatched') LIMIT 1`
        )
        .get(dispatch.task_id)
    )
    const task = this.getTask(dispatch.task_id)
    if (!hasActiveDispatch && task && task.status !== 'completed') {
      transitionLifecycleWithDb(this.db, {
        entity: 'task',
        id: dispatch.task_id,
        from: task.status,
        to: 'failed',
        projection: { completed_at: now }
      })
    }
    this.closeQuestionsForDispatch(dispatchId)
    recordFailedStartDispatchIdentity(this, this.getWorkerDispatch(dispatchId) as WorkerDispatchRow)
    if (ownsTransaction) {
      this.db.exec('COMMIT')
    }
    return this.getWorkerDispatch(dispatchId) as WorkerDispatchRow
  } catch (error) {
    if (ownsTransaction) {
      this.db.exec('ROLLBACK')
    }
    throw error
  }
}

export function markWorkerStartUnknown(
  this: OrchestrationDb,
  dispatchId: string,
  stage: string,
  reason: string,
  effects?: unknown[]
): WorkerDispatchRow {
  this.db.exec('BEGIN IMMEDIATE')
  try {
    const dispatch = this.getDispatchContextById(dispatchId)
    const worker = this.getWorkerDispatch(dispatchId)
    if (!dispatch || !worker || worker.state !== 'starting') {
      throw new OrchestrationError('dispatch_inactive', `Dispatch ${dispatchId} is not starting.`)
    }
    transitionLifecycleWithDb(this.db, {
      entity: 'worker',
      id: dispatchId,
      from: 'starting',
      to: 'start_unknown',
      projection: {
        stage,
        last_error: reason,
        updated_at: new Date().toISOString(),
        ...(effects ? { effects: JSON.stringify(effects) } : {})
      }
    })
    transitionLifecycleWithDb(this.db, {
      entity: 'dispatch',
      id: dispatchId,
      from: dispatch.status,
      to: dispatch.status
    })
    transitionLifecycleWithDb(this.db, {
      entity: 'task',
      id: dispatch.task_id,
      from: 'dispatched',
      to: 'blocked'
    })
    // Authority survives uncertainty, so its outstanding questions must remain answerable.
    this.db.exec('COMMIT')
    return this.getWorkerDispatch(dispatchId) as WorkerDispatchRow
  } catch (error) {
    this.db.exec('ROLLBACK')
    throw error
  }
}

export function getWorkerDispatch(
  this: OrchestrationDb,
  dispatchId: string
): WorkerDispatchRow | undefined {
  // An explicit projection, so SyncDatabase keeps this hot statement compiled; `SELECT *` is never cached.
  const row = this.db
    .prepare(`SELECT ${WORKER_DISPATCH_COLUMN_LIST} FROM worker_dispatches WHERE dispatch_id = ?`)
    .get(dispatchId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list is checked against WorkerDispatchRow, and projected-row-getters.test.ts verifies the returned row.
  return row as WorkerDispatchRow | undefined
}

export type WorkerDispatchOutcomeMethods = {
  retainWorkerLaunchObservation: typeof retainWorkerLaunchObservation
  markWorkerDispatchReady: typeof markWorkerDispatchReady
  failWorkerStart: typeof failWorkerStart
  markWorkerStartUnknown: typeof markWorkerStartUnknown
  getWorkerDispatch: typeof getWorkerDispatch
}

export function attachWorkerDispatchOutcome(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    retainWorkerLaunchObservation,
    markWorkerDispatchReady,
    failWorkerStart,
    markWorkerStartUnknown,
    getWorkerDispatch
  })
}
