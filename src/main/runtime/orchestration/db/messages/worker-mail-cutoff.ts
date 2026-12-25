import type { OrchestrationDb } from '../orchestration-db'

export const MAX_WORKER_MAIL_CUTOFF_ENTRIES = 1024

type Connection = OrchestrationDb['db']
type Receipt = {
  id: string
  sequence: number | bigint
  remoteQuota?: { sessionId: string; requestId: string; from: string }
}

// A writer that never ran this observer may have used the file between opens.
const workerMail = new WeakMap<Connection, Map<string, Receipt>>()

export function recordWorkerMailCutoff(
  db: OrchestrationDb,
  dispatchId: string,
  receipt: Receipt
): void {
  const connection = db.db
  let tracked = workerMail.get(connection)
  if (!tracked) {
    tracked = new Map()
    workerMail.set(connection, tracked)
    db.onClose(() => workerMail.delete(connection))
  }
  tracked.delete(dispatchId)
  tracked.set(dispatchId, receipt)
  if (tracked.size > MAX_WORKER_MAIL_CUTOFF_ENTRIES) {
    const oldest = tracked.keys().next()
    if (!oldest.done) {
      tracked.delete(oldest.value)
    }
  }
}

export function workerMailCutoff(db: OrchestrationDb, dispatchId: string): Receipt | undefined {
  return workerMail.get(db.db)?.get(dispatchId)
}

export function clearWorkerMailCutoff(connection: Connection, dispatchId: string): void {
  workerMail.get(connection)?.delete(dispatchId)
}

export function clearWorkerMailCutoffs(connection: Connection): void {
  workerMail.get(connection)?.clear()
}
