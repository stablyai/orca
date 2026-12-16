import type { OrchestrationDb } from '../orchestration-db'

type Receipt = { id: string; sequence: number | bigint }

// A writer that never ran this observer may have used the file between opens.
const workerMail = new WeakMap<OrchestrationDb, Map<string, Receipt>>()

export function recordWorkerMailCutoff(
  db: OrchestrationDb,
  dispatchId: string,
  receipt: Receipt
): void {
  let tracked = workerMail.get(db)
  if (!tracked) {
    tracked = new Map()
    workerMail.set(db, tracked)
    db.onClose(() => workerMail.delete(db))
  }
  tracked.set(dispatchId, receipt)
}

export function workerMailCutoff(db: OrchestrationDb, dispatchId: string): Receipt | undefined {
  return workerMail.get(db)?.get(dispatchId)
}
