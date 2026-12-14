import type { CoordinatorStatus } from '../orchestration-records'
import { generateId } from '../generated-id'
import type { OrchestrationDb } from '../orchestration-db'
import { everyColumnOf } from '../row-column-lists'

type FinishedObserver = (run: CoordinatorRun) => void

const finishedObservers = new Set<FinishedObserver>()

/** Each Run that reaches completed or failed, once, after its write; it may re-read the row. */
export function onCoordinatorRunFinished(observer: FinishedObserver): () => void {
  finishedObservers.add(observer)
  return () => finishedObservers.delete(observer)
}

function noteFinished(run: CoordinatorRun): void {
  if (finishedObservers.size === 0) {
    return
  }
  setImmediate(() => {
    for (const observer of finishedObservers) {
      try {
        observer(run)
      } catch (error) {
        console.warn('[orchestration] a run finish observer failed', run.id, error)
      }
    }
  })
}

export type CoordinatorRun = {
  id: string
  spec: string
  status: CoordinatorStatus
  coordinator_handle: string
  poll_interval_ms: number
  created_at: string
  completed_at: string | null
  scheduler_lost_at: string | null
  /** Whose Run it is (`DispatchStarter`), stamped when it was made; null from before. */
  starter_person: string | null
}

const COORDINATOR_RUN_COLUMN_LIST = everyColumnOf<CoordinatorRun>()([
  'id',
  'spec',
  'status',
  'coordinator_handle',
  'poll_interval_ms',
  'created_at',
  'completed_at',
  'scheduler_lost_at',
  'starter_person'
])

export function createCoordinatorRun(
  this: OrchestrationDb,
  run: {
    spec: string
    coordinatorHandle: string
    pollIntervalMs?: number
    /** Whose Run it is (`startingDispatchCreator`), stamped once; its Dispatches carry it. */
    starter?: string
  }
): CoordinatorRun {
  const id = generateId('run')
  this.db
    .prepare(
      "INSERT INTO coordinator_runs (id, spec, status, coordinator_handle, poll_interval_ms, starter_person) VALUES (?, ?, 'running', ?, ?, ?)"
    )
    .run(id, run.spec, run.coordinatorHandle, run.pollIntervalMs ?? 2000, run.starter ?? null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COORDINATOR_RUN_COLUMN_LIST names every CoordinatorRun column.
  return this.db
    .prepare(`SELECT ${COORDINATOR_RUN_COLUMN_LIST} FROM coordinator_runs WHERE id = ?`)
    .get(id) as CoordinatorRun
}

export function getCoordinatorRun(this: OrchestrationDb, id: string): CoordinatorRun | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COORDINATOR_RUN_COLUMN_LIST names every CoordinatorRun column.
  return this.db
    .prepare(`SELECT ${COORDINATOR_RUN_COLUMN_LIST} FROM coordinator_runs WHERE id = ?`)
    .get(id) as CoordinatorRun | undefined
}

export function updateCoordinatorRun(
  this: OrchestrationDb,
  id: string,
  status: CoordinatorStatus
): CoordinatorRun | undefined {
  const finished = status === 'completed' || status === 'failed'
  const completedAt = finished ? new Date().toISOString() : null
  const before = finished ? this.getCoordinatorRun(id)?.status : undefined
  this.db
    .prepare(
      'UPDATE coordinator_runs SET status = ?, completed_at = COALESCE(?, completed_at) WHERE id = ?'
    )
    .run(status, completedAt, id)
  const run = this.getCoordinatorRun(id)
  if (run && finished && before !== 'completed' && before !== 'failed') {
    noteFinished(run)
  }
  return run
}

export function getActiveCoordinatorRun(this: OrchestrationDb): CoordinatorRun | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: COORDINATOR_RUN_COLUMN_LIST names every CoordinatorRun column.
  return this.db
    .prepare(
      `SELECT ${COORDINATOR_RUN_COLUMN_LIST} FROM coordinator_runs WHERE status = 'running' ORDER BY created_at DESC LIMIT 1`
    )
    .get() as CoordinatorRun | undefined
}

export function getIdleTerminals(this: OrchestrationDb, excludeHandles: string[] = []): string[] {
  const active = this.db
    .prepare(
      "SELECT DISTINCT assignee_handle FROM dispatch_contexts WHERE status IN ('pending', 'dispatched')"
    )
    .all() as { assignee_handle: string }[]
  const busyHandles = new Set(active.map((r) => r.assignee_handle))
  for (const h of excludeHandles) {
    busyHandles.add(h)
  }
  const allHandles = this.db
    .prepare(
      // Why: alias the UNION column — otherwise the row shape depends on the first branch's column name.
      'SELECT DISTINCT to_handle AS handle FROM messages UNION SELECT DISTINCT from_handle FROM messages'
    )
    .all() as { handle: string }[]
  return [...new Set(allHandles.map((r) => r.handle))].filter((h) => !busyHandles.has(h))
}

export type CoordinatorRunStoreMethods = {
  createCoordinatorRun: typeof createCoordinatorRun
  getCoordinatorRun: typeof getCoordinatorRun
  updateCoordinatorRun: typeof updateCoordinatorRun
  getActiveCoordinatorRun: typeof getActiveCoordinatorRun
  getIdleTerminals: typeof getIdleTerminals
}

export function attachCoordinatorRunStore(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    createCoordinatorRun,
    getCoordinatorRun,
    updateCoordinatorRun,
    getActiveCoordinatorRun,
    getIdleTerminals
  })
}
