import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { OrchestrationDb } from '../orchestration-db'
import {
  checkpointOffMainThread,
  type OrchestrationCheckpointThread
} from './orchestration-checkpoint-thread'
import type { RunPartyLiveness } from './settled-run-retirement'
import { removeConversionLeftovers } from './orchestration-db-incremental-conversion'

export type BotItemDispatchHoldsReader = {
  readHeldDispatches(dispatchIds: readonly string[]): Promise<ReadonlySet<string> | 'unverified'>
  writeRevision?: () => number
}

const MINUTE = 60_000
const STARTUP_SHRINK_DELAY_MS = 10_000
const PRUNE_INTERVAL_MS = 60 * MINUTE
// Runs examined per page, kept or not.
const RUNS_PER_PAGE = 64
const EXPIRED_ROWS_PER_STEP = 256
// 4 MiB of 4 KiB pages: below this, the quit doesn't wait to return them.
const RECLAIM_MIN_FREE_PAGES = 1024

/** At the end of a clean quit: the checkpoint thread returns free pages of an incremental file. */
export async function reclaimOrchestrationFreePagesAtQuit(
  orchestrationDb: OrchestrationDb,
  checkpoints: OrchestrationCheckpointThread | undefined
): Promise<{ pages: number; ms: number } | null> {
  const { db } = orchestrationDb
  const free = (): number => Number(db.pragma('freelist_count', { simple: true }))
  if (
    !checkpoints ||
    db.isTransaction ||
    Number(db.pragma('auto_vacuum', { simple: true })) !== 2
  ) {
    return null
  }
  const before = free()
  if (before < RECLAIM_MIN_FREE_PAGES) {
    return null
  }
  const started = performance.now()
  await checkpoints.reclaimFreePages()
  return { pages: before - free(), ms: Math.round(performance.now() - started) }
}

/** Prunes settled internal history every hour, at a tenth of the thread; free pages return at quit. */
export class OrchestrationDbMaintenance {
  private readonly stopped = new AbortController()
  private timer: NodeJS.Timeout | undefined
  private startupShrinkTimer: NodeJS.Timeout | undefined
  private work = 0
  private checkpoints: OrchestrationCheckpointThread | undefined
  private ownsCheckpoints = true
  private leftoversRemoved = false
  // This session's last prune, kept even when persisting it fails, so a failed write doesn't rescan every minute.
  private prunedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly chatIsReadable: (dispatchId: string) => boolean,
    private readonly runPartyLiveness: RunPartyLiveness,
    private readonly filename?: string,
    sharedCheckpoints?: OrchestrationCheckpointThread,
    private readonly botItemDispatchHolds?: () => BotItemDispatchHoldsReader | undefined
  ) {
    if (sharedCheckpoints) {
      this.checkpoints = sharedCheckpoints
      this.ownsCheckpoints = false
    }
  }

  start(): void {
    if (this.checkpoints) {
      this.checkpoints.enableIdleWatch()
    } else {
      this.checkpoints = checkpointOffMainThread(this.orchestrationDb)
      this.ownsCheckpoints = true
    }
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
    const exited = this.ownsCheckpoints
      ? (this.checkpoints?.stop() ?? Promise.resolve())
      : Promise.resolve()
    this.checkpoints = undefined
    this.stopped.abort()
    clearTimeout(this.startupShrinkTimer)
    this.startupShrinkTimer = undefined
    clearTimeout(this.timer)
    this.timer = undefined
    return exited
  }

  /** At the end of a clean quit: the checkpoint thread returns free pages of an incremental file. */
  async reclaimFreePagesAtQuit(): Promise<{ pages: number; ms: number } | null> {
    // No prune step or timer may write from main while the thread reclaims; a paused prune ends at its next slice.
    this.stopped.abort()
    clearTimeout(this.startupShrinkTimer)
    clearTimeout(this.timer)
    return reclaimOrchestrationFreePagesAtQuit(this.orchestrationDb, this.checkpoints)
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
    const pruned = this.pruneIsDue()
    if (pruned && !(await this.prune())) {
      return
    }
    if (this.filename && !this.leftoversRemoved) {
      this.leftoversRemoved = true
      await removeConversionLeftovers(this.filename)
    }
    // Only shrink SQLite's page cache after an hourly prune sweep, not every 60s during active use.
    if (pruned) {
      this.shrinkMemory()
    }
  }

  private shrinkMemory(): void {
    try {
      if (this.orchestrationDb.db.isTransaction) {
        return
      }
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
    if (this.stopped.signal.aborted) {
      return false
    }
    this.prunedAt = Date.now()
    // Persisted so a restart does not rescan before the interval.
    this.recordPrune()
    return true
  }

  /** False when stopped mid-way. */
  private async retireSettledRuns(): Promise<boolean> {
    const [
      { deleteExpiredOrchestrationRows, EXPIRED_ROW_SWEEPS, listRetiredRunCandidates },
      { retireSettledRun },
      { isRunShellRetired }
    ] = await Promise.all([
      import('./settled-run-retention'),
      import('./settled-run-retirement'),
      import('./settled-run-retirement-scan')
    ])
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
        const holdsReader = this.botItemDispatchHolds?.()
        let runLiveness = this.runPartyLiveness
        if (holdsReader) {
          const dispatchIds = await this.slice(() =>
            isRunShellRetired(db.db, runId)
              ? db.db
                  .prepare('SELECT id FROM dispatch_contexts WHERE run_id = ?1')
                  .all(runId)
                  .map((row) => String(row.id))
              : null
          )
          if (dispatchIds === undefined) {
            return false
          }
          if (dispatchIds === null) {
            continue
          }
          if (dispatchIds.length > 0) {
            const revBefore = holdsReader.writeRevision?.()
            const held = await holdsReader.readHeldDispatches(dispatchIds)
            if (this.stopped.signal.aborted) {
              return false
            }
            if (held === 'unverified' || held.size > 0) {
              continue
            }
            const changed =
              revBefore !== undefined
                ? () => holdsReader.writeRevision?.() !== revBefore
                : undefined
            runLiveness = {
              ...this.runPartyLiveness,
              isHeldDispatch: (id) => held.has(id) || Boolean(changed?.()),
              hasExternalHoldChange: changed
            }
          }
        }
        const steps = retireSettledRun(db, runId, runLiveness)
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
