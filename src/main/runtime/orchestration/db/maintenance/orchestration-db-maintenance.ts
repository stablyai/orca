import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { OrchestrationDb } from '../orchestration-db'
import { checkpointOffMainThread } from './orchestration-checkpoint-thread'
import type { RunPartyLiveness } from './settled-run-retirement'
import type { OrchestrationDbCompaction } from './orchestration-db-compaction'

const MINUTE = 60_000
const STARTUP_SHRINK_DELAY_MS = 10_000
const PRUNE_INTERVAL_MS = 60 * MINUTE
// Runs examined per page, kept or not.
const RUNS_PER_PAGE = 64
const EXPIRED_ROWS_PER_STEP = 256
// Bound each minute's reclaim, as the chat journal does.
const RECLAIM_PAGES_PER_PASS = 1024
const RECLAIM_PAGES_PER_STEP = 16

/** Prunes settled internal history every hour and returns free pages, at a tenth of the thread. */
export class OrchestrationDbMaintenance {
  private readonly stopped = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private startupShrinkTimer: NodeJS.Timeout | undefined
  private work = 0
  // This session's last prune, which a bookkeeping write skipped for a waiting copy doesn't persist.
  private prunedAt = Number.NEGATIVE_INFINITY
  private restoreCheckpoints: (() => Promise<void>) | undefined

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly chatIsReadable: (dispatchId: string) => boolean,
    private readonly runPartyLiveness: RunPartyLiveness,
    private readonly compaction?: Pick<
      OrchestrationDbCompaction,
      'defersPrune' | 'hasCopy' | 'stop' | 'tick'
    >
  ) {}

  start(): void {
    this.restoreCheckpoints ??= checkpointOffMainThread(this.orchestrationDb)
    if (!this.startupShrinkTimer && !this.stopped.signal.aborted) {
      this.startupShrinkTimer = setTimeout(() => {
        this.startupShrinkTimer = undefined
        if (!this.stopped.signal.aborted) {
          this.shrinkMemory()
        }
      }, STARTUP_SHRINK_DELAY_MS)
      this.startupShrinkTimer.unref()
    }
    this.arm()
  }

  /** Resolves once the checkpoint thread, and its connection, are gone. */
  stop(): Promise<void> {
    const exited = this.restoreCheckpoints?.() ?? Promise.resolve()
    this.restoreCheckpoints = undefined
    this.stopped.abort()
    this.compaction?.stop()
    clearTimeout(this.startupShrinkTimer)
    this.startupShrinkTimer = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    return exited
  }

  private arm(): void {
    if (this.stopped.signal.aborted) {
      return
    }
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.pass()
        .catch((error) => {
          if (!this.stopped.signal.aborted) {
            console.warn('[orchestration] database maintenance failed', error)
          }
        })
        .finally(() => this.arm())
    }, MINUTE)
    this.timer.unref()
  }

  private async pass(): Promise<void> {
    // A copy waiting for quit would go stale on the prune's writes, so retention waits for it, for a day at most.
    if (!this.compaction?.defersPrune && this.pruneIsDue() && !(await this.prune())) {
      return
    }
    // Converts a file made before incremental auto-vacuum, and clears what a past conversion left.
    await this.compaction?.tick()
    // Only incremental files can return pages; others reuse them as they are freed.
    if (Number(this.orchestrationDb.db.pragma('auto_vacuum', { simple: true })) === 2) {
      for (let page = 0; page < RECLAIM_PAGES_PER_PASS; page += RECLAIM_PAGES_PER_STEP) {
        if (!(await this.slice(() => this.reclaimFreePages()))) {
          return
        }
      }
    }
    this.shrinkMemory()
  }

  private shrinkMemory(): void {
    if (this.orchestrationDb.db.isTransaction) {
      return
    }
    try {
      this.orchestrationDb.db.pragma('shrink_memory')
    } catch {
      // Best-effort release of SQLite page cache.
    }
  }

  /** False when stopped mid-way. */
  private async prune(): Promise<boolean> {
    const { pruneSettledChatOutputCopies } = await import('./settled-chat-output-copy-prune')
    if (this.stopped.signal.aborted) {
      return false
    }
    const changesBefore = this.totalChanges()
    const settledRuns = new Map<string, boolean>()
    for (let after: string | null = ''; after !== null;) {
      const page = await this.slice(() =>
        pruneSettledChatOutputCopies(this.orchestrationDb, after!, this.chatIsReadable, settledRuns)
      )
      if (!page) {
        return false
      }
      after = page.next
    }
    try {
      if (!(await this.retireSettledRuns())) {
        return false
      }
    } catch (error) {
      // Recorded anyway, so a lasting failure is retried hourly, not every minute.
      console.warn('[orchestration] settled Run retention failed', error)
    }
    this.prunedAt = Date.now()
    // Persisted so a restart does not rescan before the interval, unless the prune changed nothing and the
    // write alone would make a copy waiting for quit stale.
    if (!this.compaction?.hasCopy || this.totalChanges() !== changesBefore) {
      this.recordPrune()
    }
    return true
  }

  private totalChanges(): number {
    return Number(this.orchestrationDb.db.prepare('SELECT total_changes() AS n').get()?.n)
  }

  /** False when stopped mid-way. */
  private async retireSettledRuns(): Promise<boolean> {
    const [
      { deleteExpiredOrchestrationRows, EXPIRED_ROW_SWEEPS, listRetiredRunCandidates },
      { retireSettledRun }
    ] = await Promise.all([import('./settled-run-retention'), import('./settled-run-retirement')])
    if (this.stopped.signal.aborted) {
      return false
    }
    const db = this.orchestrationDb
    for (let after: string | null = ''; after !== null;) {
      const from: string = after
      const page = await this.slice(() => listRetiredRunCandidates(db, from, RUNS_PER_PAGE))
      if (!page) {
        return false
      }
      for (const runId of page.candidates) {
        const steps = retireSettledRun(db, runId, this.runPartyLiveness)
        for (let done = false; !done;) {
          const step = await this.slice(() => {
            try {
              return steps.next().done === true
            } catch (error) {
              // One Run that cannot go must not hold back the others; the next pass retries it.
              console.warn('[orchestration] settled Run retention failed', { runId, error })
              return true
            }
          })
          if (step === undefined) {
            try {
              // Stopped mid-Run: closing the steps ends the Run's write watch.
              steps.return(false)
            } catch {
              // A database closed since took its watch with it.
            }
            return false
          }
          done = step
        }
      }
      after = page.next
    }
    for (let sweep = 0; sweep < EXPIRED_ROW_SWEEPS; sweep++) {
      for (let after: number | null = 0; after !== null;) {
        const from: number = after
        const next = await this.slice(() =>
          deleteExpiredOrchestrationRows(db, sweep, from, EXPIRED_ROWS_PER_STEP)
        )
        if (next === undefined) {
          return false
        }
        after = next
      }
    }
    return true
  }

  private pruneIsDue(): boolean {
    if (Date.now() - this.prunedAt < PRUNE_INTERVAL_MS) {
      return false
    }
    const row = this.orchestrationDb.db
      .prepare('SELECT pruned_at FROM orchestration_maintenance WHERE id = 1')
      .get()
    return !row || Date.now() - Number(row.pruned_at) >= PRUNE_INTERVAL_MS
  }

  private recordPrune(): void {
    this.orchestrationDb.db
      .prepare(
        `INSERT INTO orchestration_maintenance (id, pruned_at) VALUES (1, ?)
         ON CONFLICT(id) DO UPDATE SET pruned_at = excluded.pruned_at`
      )
      .run(Date.now())
  }

  /** True while free pages remain. */
  private reclaimFreePages(): boolean {
    const free = Number(this.orchestrationDb.db.pragma('freelist_count', { simple: true }))
    if (free > 0) {
      this.orchestrationDb.db.exec(`PRAGMA incremental_vacuum(${RECLAIM_PAGES_PER_STEP})`)
    }
    return free > RECLAIM_PAGES_PER_STEP
  }

  /** Runs one bounded step, then rests nine times its work once 25 ms accumulates. */
  private async slice<T>(step: () => T): Promise<T | undefined> {
    await setImmediate()
    if (this.stopped.signal.aborted) {
      return undefined
    }
    const started = performance.now()
    const result = step()
    this.work += performance.now() - started
    if (this.work >= 25) {
      try {
        await delay(this.work * 9, undefined, { signal: this.stopped.signal, ref: false })
      } catch {
        return undefined
      }
      this.work = 0
    }
    return result
  }
}
