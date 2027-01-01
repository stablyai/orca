import { setImmediate, setTimeout as delay } from 'node:timers/promises'
import type { OrchestrationDb } from '../orchestration-db'
import {
  checkpointOffMainThread,
  type OrchestrationCheckpointThread
} from './orchestration-checkpoint-thread'
import type { RunPartyLiveness } from './settled-run-retirement'
import type { BotItemDispatchHoldsReader } from './settled-run-retirement-holds'
import { removeConversionLeftovers } from './orchestration-db-incremental-conversion'

export type { BotItemDispatchHoldsReader }

const MINUTE = 60_000
const STARTUP_SHRINK_DELAY_MS = 10_000
const PRUNE_INTERVAL_MS = 60 * MINUTE
// Runs examined per page, kept or not.
const RUNS_PER_PAGE = 64
const EXPIRED_ROWS_PER_STEP = 256
/** How long the first retirement waits for the usage pass before it. */
const USAGE_PASS_WAIT_MS = MINUTE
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

type BeforeOrchestrationRetirement = (
  filename: string | undefined,
  lastPrunedAt: number | null,
  signal: AbortSignal
) => Promise<void>
let beforeRetirementHook: BeforeOrchestrationRetirement | undefined
export function setOrchestrationPreRetirementHook(hook?: BeforeOrchestrationRetirement): void {
  beforeRetirementHook = hook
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
  private usagePassDone = false

  constructor(
    private readonly orchestrationDb: OrchestrationDb,
    private readonly chatIsReadable: (dispatchId: string) => boolean,
    private readonly runPartyLiveness: RunPartyLiveness,
    private readonly filename?: string,
    sharedCheckpoints?: OrchestrationCheckpointThread,
    private readonly botItemDispatchHolds?: () => BotItemDispatchHoldsReader | undefined,
    private readonly recordWorkerUsage?: () => Promise<unknown>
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
    const lastPrunedAt = this.duePruneLastAt()
    const pruned = lastPrunedAt !== undefined
    if (pruned && !(await this.prune(lastPrunedAt))) {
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
  private async prune(lastPrunedAt: number | null): Promise<boolean> {
    if (beforeRetirementHook && !this.stopped.signal.aborted) {
      await beforeRetirementHook(this.filename, lastPrunedAt, this.stopped.signal).catch(
        (error) => {
          if (!this.stopped.signal.aborted) {
            console.warn('[orchestration] pre-retirement hook failed', error)
          }
        }
      )
      if (this.stopped.signal.aborted) {
        return false
      }
    }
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
    if (!this.usagePassDone) {
      this.usagePassDone = true
      await this.passUsageOnce()
      if (this.stopped.signal.aborted) {
        return false
      }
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

  /** A Dispatch retired before its usage is recorded never reaches the report. Failing or hanging, this only delays retirement. */
  private async passUsageOnce(): Promise<void> {
    if (!this.recordWorkerUsage) {
      return
    }
    let waited: NodeJS.Timeout | undefined
    try {
      await Promise.race([
        this.recordWorkerUsage(),
        new Promise<void>((resolve) => {
          waited = setTimeout(resolve, USAGE_PASS_WAIT_MS)
          waited.unref()
        })
      ])
    } catch (error) {
      console.warn('[orchestration] recording worker usage before retirement failed', error)
    } finally {
      clearTimeout(waited)
    }
  }

  /** False when stopped mid-way. */
  private async retireSettledRuns(): Promise<boolean> {
    const [
      { deleteExpiredOrchestrationRows, EXPIRED_ROW_SWEEPS, listRetiredRunCandidates },
      { retireSettledRun },
      { retireSettledRunWithHolds }
    ] = await Promise.all([
      import('./settled-run-retention'),
      import('./settled-run-retirement'),
      import('./settled-run-retirement-holds')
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
        const outcome = await retireSettledRunWithHolds({
          db,
          runId,
          liveness: this.runPartyLiveness,
          startSteps: (liveness) => retireSettledRun(db, runId, liveness),
          holds: this.botItemDispatchHolds?.(),
          slice: (step) => this.slice(step),
          isStopped: () => this.stopped.signal.aborted
        })
        if (outcome === 'stopped') {
          return false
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

  /** Returns the last known prune time when due (null if never), or undefined when not due. */
  private duePruneLastAt(): number | null | undefined {
    const now = Date.now()
    if (now - this.prunedAt < PRUNE_INTERVAL_MS) {
      return undefined
    }
    const row = this.orchestrationDb.db.withoutActivityTracking(() =>
      this.orchestrationDb.db
        .prepare('SELECT pruned_at FROM orchestration_maintenance WHERE id = 1')
        .get()
    )
    const persisted = row && Number.isFinite(Number(row.pruned_at)) ? Number(row.pruned_at) : null
    if (persisted !== null && now - persisted < PRUNE_INTERVAL_MS) {
      return undefined
    }
    const last = Math.max(this.prunedAt, persisted ?? Number.NEGATIVE_INFINITY)
    return Number.isFinite(last) ? last : null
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
