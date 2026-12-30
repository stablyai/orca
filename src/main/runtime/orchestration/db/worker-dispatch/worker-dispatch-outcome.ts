import { OrchestrationStore } from '../orchestration-store'
import type { WorkerDispatchRow } from '../orchestration-records'
import { OrchestrationError } from '../../orchestration-error'
import type { OrchestrationDb } from '../orchestration-db'
import { transitionLifecycleWithDb } from '../lifecycle-transition'
import { recordFailedStartDispatchIdentity } from '../worker-terminal/failed-start-dispatch-identity'
import { DISPATCH_CIRCUIT_BREAK_FAILURES } from '../dispatch-context/dispatch-circuit-breaker'
import { runInImmediateTransaction } from '../worker-terminal/worker-terminal-still-owned-listing'
import { isTransientSqliteContention } from '../../../../sqlite/sqlite-read-failure'
import { logWorkerLaunchObservationFailure } from '../../workers/launch/worker-launch-observation'
import { WORKER_DISPATCH_COLUMN_LIST } from '../row-column-lists'
import { resumeTaskBlockedByUnknownStart } from '../dispatch-context/task-dispatch-reconciliation'

type Observation = { merge: (json: string) => string; failed: () => void }
const pending = new WeakMap<OrchestrationDb, Map<string, Observation>>()

export function queueWorkerObservation(
  db: OrchestrationDb,
  dispatchId: string,
  observation: Observation
): void {
  const scheduled = pending.get(db)
  if (scheduled) {
    scheduled.set(dispatchId, observation)
    return
  }
  const queue = new Map([[dispatchId, observation]])
  pending.set(db, queue)
  const deadline = Date.now() + 5000
  const flush = (closing = false) => {
    try {
      const changed = Array.from(queue).some(([id, latest]) => {
        const stored = storedWorkerDispatch(db.db, id)?.start_options
        return stored !== undefined && latest.merge(stored) !== stored
      })
      if (!changed) {
        pending.delete(db)
        unsubscribe()
        return
      }
      const timeout = Number(db.db.pragma('busy_timeout', { simple: true }))
      db.db.exec('PRAGMA busy_timeout = 0')
      try {
        runInImmediateTransaction(db, () => {
          for (const [id, latest] of queue) {
            updateWorkerObservation(db, id, latest.merge)
          }
        })
      } finally {
        db.db.exec(`PRAGMA busy_timeout = ${timeout}`)
      }
    } catch (error) {
      if (!closing && isTransientSqliteContention(error) && Date.now() < deadline) {
        timer = setTimeout(flush, 50)
        return
      }
      for (const latest of queue.values()) {
        latest.failed()
      }
      logWorkerLaunchObservationFailure(error)
    }
    pending.delete(db)
    unsubscribe()
  }
  let timer = setTimeout(flush, 0)
  const unsubscribe = db.onClose(() => {
    clearTimeout(timer)
    flush(true)
  })
}

export function updateWorkerObservation(
  db: OrchestrationDb,
  dispatchId: string,
  merge: (json: string) => string
): void {
  const worker = storedWorkerDispatch(db.db, dispatchId)
  if (!worker) {
    return
  }
  const options = merge(worker.start_options)
  if (options === worker.start_options) {
    return
  }
  const write = () => {
    const result = db.db
      .prepare(
        'UPDATE worker_dispatches SET start_options = ? WHERE dispatch_id = ? AND start_options = ?'
      )
      .run(options, dispatchId, worker.start_options)
    if (result.changes) {
      db.workerDockSources?.changedDispatch(dispatchId)
    }
  }
  if (db.db.isTransaction) {
    write()
  } else {
    runInImmediateTransaction(db, write)
  }
}

function storedWorkerDispatch(
  db: OrchestrationDb['db'],
  dispatchId: string
): WorkerDispatchRow | undefined {
  // An explicit projection, so SyncDatabase keeps this hot statement compiled; `SELECT *` is never cached.
  const row = db
    .prepare(`SELECT ${WORKER_DISPATCH_COLUMN_LIST} FROM worker_dispatches WHERE dispatch_id = ?`)
    .get(dispatchId)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list is checked against WorkerDispatchRow, and projected-row-getters.test.ts verifies the returned row.
  return row as WorkerDispatchRow | undefined
}

export class WorkerDispatchStore extends OrchestrationStore {
  mergeWorkerStartOptions(dispatchId: string, merge: (json: string) => string): void {
    return this.notifyCrewAfter('mergeWorkerStartOptions', dispatchId, () => {
      updateWorkerObservation(this.orchestration, dispatchId, merge)
    })
  }

  /** `from: 'start_unknown'` is a start whose turn was seen only later: it lifts the block that put on its Task. */
  markWorkerDispatchReady(
    dispatchId: string,
    effects?: unknown[],
    from: 'starting' | 'start_unknown' = 'starting'
  ): WorkerDispatchRow {
    return this.notifyCrewAfter('markWorkerDispatchReady', dispatchId, () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
        const worker = this.getWorkerDispatch(dispatchId)
        if (!dispatch || dispatch.status !== 'pending' || worker?.state !== from) {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${dispatchId} is not ${from}.`
          )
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
          resumeTaskBlockedByUnknownStart(this.orchestration, dispatch.task_id)
        }
        this.db.exec('COMMIT')
        return this.getWorkerDispatch(dispatchId) as WorkerDispatchRow
      } catch (error) {
        this.db.exec('ROLLBACK')
        throw error
      }
    })
  }

  failWorkerStart(
    dispatchId: string,
    stage: string,
    reason: string,
    options: { terminationReason?: string } = {}
  ): WorkerDispatchRow {
    return this.notifyCrewAfter('failWorkerStart', dispatchId, () => {
      const ownsTransaction = !this.db.isTransaction
      if (ownsTransaction) {
        this.db.exec('BEGIN IMMEDIATE')
      }
      try {
        const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
        const worker = this.getWorkerDispatch(dispatchId)
        if (!dispatch || !worker || worker.state !== 'starting') {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${dispatchId} is not starting.`
          )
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
            termination_reason: options.terminationReason ?? dispatch.termination_reason,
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
        const task = this.orchestration.tasks.getTask(dispatch.task_id)
        if (!hasActiveDispatch && task && task.status !== 'completed') {
          transitionLifecycleWithDb(this.db, {
            entity: 'task',
            id: dispatch.task_id,
            from: task.status,
            to: 'failed',
            projection: { completed_at: now }
          })
        }
        this.orchestration.questions.closeQuestionsForDispatch(dispatchId)
        recordFailedStartDispatchIdentity(
          this.orchestration,
          this.getWorkerDispatch(dispatchId) as WorkerDispatchRow
        )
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
    })
  }

  markWorkerStartUnknown(
    dispatchId: string,
    stage: string,
    reason: string,
    effects?: unknown[]
  ): WorkerDispatchRow {
    return this.notifyCrewAfter('markWorkerStartUnknown', dispatchId, () => {
      this.db.exec('BEGIN IMMEDIATE')
      try {
        const dispatch = this.orchestration.dispatches.getDispatchContextById(dispatchId)
        const worker = this.getWorkerDispatch(dispatchId)
        if (!dispatch || !worker || worker.state !== 'starting') {
          throw new OrchestrationError(
            'dispatch_inactive',
            `Dispatch ${dispatchId} is not starting.`
          )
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
    })
  }

  getWorkerDispatch(dispatchId: string): WorkerDispatchRow | undefined {
    const worker = storedWorkerDispatch(this.db, dispatchId)
    // A completion or workerShow can read the dispatch before the deferred write.
    const observation = pending.get(this.orchestration)?.get(dispatchId)
    if (worker && observation) {
      worker.start_options = observation.merge(worker.start_options)
    }
    return worker
  }

  hasRecordedAutomationKeepWorkersOpen(dispatchId: string): boolean {
    const startOptions = this.getWorkerDispatch(dispatchId)?.start_options
    if (startOptions) {
      try {
        const parsed: unknown = JSON.parse(startOptions)
        if (
          typeof parsed === 'object' &&
          parsed !== null &&
          'automationKeepWorkersOpen' in parsed &&
          parsed.automationKeepWorkersOpen === true
        ) {
          return true
        }
      } catch {
        // Ignore malformed start_options and fall through to remote provenance.
      }
    }
    const row = this.db
      .prepare('SELECT automation_keep_workers_open FROM remote_dispatches WHERE dispatch_id = ?')
      .get(dispatchId)
    return Boolean(
      row &&
      typeof row === 'object' &&
      'automation_keep_workers_open' in row &&
      row.automation_keep_workers_open === 1
    )
  }
}
