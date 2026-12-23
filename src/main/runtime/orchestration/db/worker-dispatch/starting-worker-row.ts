import type { OrchestrationDb } from '../orchestration-db'
import { markPersistentWorker } from '../worker-presence/persistent-worker-store'

/** Runs inside the start's transaction, so a Dispatch never exists without what it opted into. */
export function insertStartingWorkerRow(
  db: OrchestrationDb,
  dispatchId: string,
  params: { runtimeEpoch?: string; startOptions: unknown; persistent?: boolean }
): void {
  db.db
    .prepare(
      `INSERT INTO worker_dispatches (
         dispatch_id, runtime_epoch, state, stage, start_options
       ) VALUES (?, ?, 'starting', 'accepted', ?)`
    )
    .run(dispatchId, params.runtimeEpoch ?? null, JSON.stringify(params.startOptions))
  if (params.persistent) {
    markPersistentWorker(db, dispatchId)
  }
}
