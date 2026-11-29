// Wakes islands after a handoff relation commits. Mail is stored inside callers' transactions, and a
// lifecycle COMMIT/RELEASE or a bot request's admission notifies nobody after it commits, so the wake
// waits for the outermost transaction itself: one unref'd mail timer per database, backing off to once a
// second while a transaction stays open (an in-memory check, no SQL), cancelled when the database
// closes or the queue empties. A rolled-back mail is gone by then, so it wakes no one. Backfill pages
// run on their own timer, one per macrotask, with the same back-off while a transaction stays open.
import type { OrchestrationDb } from '../db/orchestration-db'
import {
  backfillWorkerDockDelegations,
  workerDockDelegationsBackfilled
} from './worker-dock-delegations'
import { onStructuredAgentSessionHostChanged } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

const MAX_DELAY_MS = 1000

export class WorkerDockDelegationWake {
  private readonly pending = new Map<string, string>()
  private backfill = false
  private microtask = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private delay = 0
  private backfillTimer: ReturnType<typeof setTimeout> | undefined
  private backfillDelay = 0
  private closed = false

  constructor(private readonly db: OrchestrationDb) {
    db.onClose(() => this.dispose())
  }

  /** A relation was written with this mail; its sender's island looks again once the mail commits. */
  queue(source: string, messageId: string): void {
    if (this.closed) {
      return
    }
    this.pending.set(messageId, source)
    this.schedule()
  }

  /** Runs the one-time backfill, one page per event-loop turn (never in a microtask, so a page's
   *  re-reads and the next page never share a turn), as soon as no transaction is open. */
  requestBackfill(): void {
    if (this.closed) {
      return
    }
    this.backfill = true
    this.scheduleBackfill(0)
  }

  get armed(): boolean {
    return this.microtask || this.timer !== undefined || this.backfillTimer !== undefined
  }

  private schedule(): void {
    if (this.microtask || this.timer !== undefined) {
      return
    }
    this.microtask = true
    queueMicrotask(() => {
      this.microtask = false
      this.flush()
    })
  }

  private flush(): void {
    if (this.closed || !this.pending.size) {
      this.delay = 0
      return
    }
    if (this.db.db.isTransaction) {
      this.delay = Math.min(MAX_DELAY_MS, Math.max(1, this.delay * 2))
      this.timer = setTimeout(() => {
        this.timer = undefined
        this.flush()
      }, this.delay)
      this.timer.unref?.()
      return
    }
    this.delay = 0
    const pending = [...this.pending]
    this.pending.clear()
    const committed = new Set(
      this.db.db
        .prepare('SELECT m.id FROM json_each(?) selected JOIN messages m ON m.id = selected.value')
        .all(JSON.stringify(pending.map(([id]) => id)))
        .map((row) => String(row.id))
    )
    this.wake(pending.flatMap(([id, source]) => (committed.has(id) ? [source] : [])))
  }

  private scheduleBackfill(delay: number): void {
    if (this.backfillTimer !== undefined) {
      return
    }
    this.backfillTimer = setTimeout(() => {
      this.backfillTimer = undefined
      this.runBackfill()
    }, delay)
    this.backfillTimer.unref?.()
  }

  private runBackfill(): void {
    if (this.closed || !this.backfill) {
      this.backfillDelay = 0
      return
    }
    if (this.db.db.isTransaction) {
      this.backfillDelay = Math.min(MAX_DELAY_MS, Math.max(1, this.backfillDelay * 2))
      this.scheduleBackfill(this.backfillDelay)
      return
    }
    this.backfillDelay = 0
    let backfilled: string[] | null = null
    try {
      backfilled = backfillWorkerDockDelegations(this.db)
    } catch {
      // The page rolled back with its cursor; the next current read or host change asks again.
    }
    // Not run while the session lineage is still loading: the host hook asks again. A page ran and
    // more remain: the next one runs on a later turn, so no one turn holds the main thread long.
    this.backfill = backfilled !== null && !workerDockDelegationsBackfilled(this.db)
    this.wake(backfilled ?? [])
    if (this.backfill) {
      this.scheduleBackfill(0)
    }
  }

  private wake(sources: Iterable<string>): void {
    const unique = new Set(sources)
    for (const source of unique) {
      this.db.workerDockSources.invalidate(source)
    }
    if (unique.size) {
      this.db.crewChanges.notify(new Set(['topology']))
    }
  }

  private dispose(): void {
    this.closed = true
    this.pending.clear()
    this.backfill = false
    clearTimeout(this.timer)
    this.timer = undefined
    clearTimeout(this.backfillTimer)
    this.backfillTimer = undefined
  }
}

const wakes = new WeakMap<OrchestrationDb, WorkerDockDelegationWake>()

export function workerDockDelegationWake(db: OrchestrationDb): WorkerDockDelegationWake {
  let wake = wakes.get(db)
  if (!wake) {
    wake = new WorkerDockDelegationWake(db)
    wakes.set(db, wake)
  }
  return wake
}

/** Runs the backfill now and again whenever the session host (and with it the chats' lineage) is
 *  installed; the watch ends with the database. Returns its disposer. */
export function watchWorkerDockBackfillHost(db: OrchestrationDb): () => void {
  const backfill = () => workerDockDelegationWake(db).requestBackfill()
  const unwatchHost = onStructuredAgentSessionHostChanged(backfill)
  const unwatchClose = db.onClose(() => unwatchHost())
  backfill()
  return () => {
    unwatchHost()
    unwatchClose()
  }
}
