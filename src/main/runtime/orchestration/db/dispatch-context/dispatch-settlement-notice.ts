import type Database from '../../../../sqlite/sync-database'

// Per-db, as workerDockSourcesFor: transitionLifecycleWithDb is a free function on the raw handle.
const sources = new WeakMap<Database.Database, DispatchSettlementNotice>()
export function dispatchSettlementNoticeFor(
  db: Database.Database
): DispatchSettlementNotice | undefined {
  return sources.get(db)
}

/** Every Dispatch settlement notes here; the runtime's listener decides, once the write committed,
 *  whether the coordinator still owes an outcome. Synchronous settlement lets the microtask run
 *  after the outermost commit or rollback, as the mail hand-back queue does. */
export class DispatchSettlementNotice {
  listener: ((dispatchId: string) => void) | undefined
  private readonly pending: string[] = []

  constructor(db: Database.Database) {
    sources.set(db, this)
  }

  note(dispatchId: string): void {
    this.pending.push(dispatchId)
    if (this.pending.length === 1) {
      // shortcut: the queue is in memory, so a crash between commit and flush loses the notice;
      // upgrade to a durable re-drive if a settled-undelivered sweep is ever needed at startup.
      queueMicrotask(() => {
        for (const id of this.pending.splice(0)) {
          this.listener?.(id)
        }
      })
    }
  }
}
