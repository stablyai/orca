import { rm } from 'node:fs/promises'
import type { JournalSqlActivity } from './journal-sql-activity'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalVacuumEligibilityReopen } from './journal-sql-protocol'
import {
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath
} from './database/journal-domain-vacuum-paths'
import {
  removeDatabaseWithSidecarsAsync,
  runBackgroundJournalVacuumWorker,
  type JournalVacuumWorkerOutcome
} from './journal-vacuum-worker-runner'

const MINUTE = 60_000
const DEFAULT_RETRY_BACKOFF_MS = 10 * MINUTE
const MAX_BACKOFF_MS = 60 * MINUTE
const DEFAULT_MAX_ATTEMPTS_PER_LAUNCH = 2
/** Uninterrupted idle dwell required before spawning the background read-only VACUUM INTO process. */
export const DEFAULT_VACUUM_IDLE_QUIESCE_MS = 45_000

export type JournalVacuumCompactionPassOptions = {
  idleQuiesceMs?: number
  retryBackoffMs?: number
  maxAttemptsPerLaunch?: number
  runWorker?: typeof runBackgroundJournalVacuumWorker
  onResume?: () => void
}

type VacuumWriterPort = Pick<
  JournalSqlOwner,
  'maintain' | 'prepareVacuumSnapshot' | 'stageVacuumSnapshot'
>

async function removePendingSwapArtifactsAsync(dbPath: string): Promise<void> {
  const manifestPath = journalDomainPendingManifestPath(dbPath)
  await Promise.allSettled([
    rm(manifestPath, { force: true }),
    rm(`${manifestPath}.tmp`, { force: true }),
    removeDatabaseWithSidecarsAsync(journalDomainPendingCompactPath(dbPath))
  ])
}

/**
 * Coordinates one-time post-backfill compaction from the maintenance owner:
 * (a) runs read-only `VACUUM INTO` in a killable low-priority child process only while idle,
 * (b) aborts and discards immediately on any writer mutation (bounded per launch with backoff),
 * (c) stages a verified pending swap manifest on the writer for the next launch's pre-open swap.
 */
export class JournalVacuumCompactionPass {
  private done = false
  private ready = false
  private emptySettled = false
  private waitingSettled = false
  private missingCursorChecks = 0
  private lowDiskSkipped = false
  private attemptsThisLaunch = 0
  private retryAt = 0
  private retryDelayMs: number
  private inFlightAbort: AbortController | undefined
  private pendingSwap = false
  private mutationEpoch = 0
  private runCounter = 0
  private readonly idleQuiesceMs: number
  private readonly maxAttemptsPerLaunch: number
  private readonly runWorker: typeof runBackgroundJournalVacuumWorker
  private readonly onResume: (() => void) | undefined

  constructor(
    private readonly dbPath: string,
    private readonly writer: VacuumWriterPort,
    private readonly activity: JournalSqlActivity,
    private readonly stopped: AbortSignal,
    private readonly onError: (error: unknown) => void,
    options: JournalVacuumCompactionPassOptions = {}
  ) {
    this.idleQuiesceMs = options.idleQuiesceMs ?? DEFAULT_VACUUM_IDLE_QUIESCE_MS
    this.retryDelayMs = options.retryBackoffMs ?? DEFAULT_RETRY_BACKOFF_MS
    this.maxAttemptsPerLaunch = options.maxAttemptsPerLaunch ?? DEFAULT_MAX_ATTEMPTS_PER_LAUNCH
    this.runWorker = options.runWorker ?? runBackgroundJournalVacuumWorker
    this.onResume = options.onResume
  }

  get isInFlight(): boolean {
    return this.inFlightAbort !== undefined
  }

  get hasPendingSwap(): boolean {
    return this.pendingSwap
  }

  /** Called synchronously on any mutating writer request: aborts in-flight work and drops staged swaps. */
  noteWriterMutation(reopen: JournalVacuumEligibilityReopen = 'write'): void {
    this.mutationEpoch++
    if (reopen === 'write') {
      this.emptySettled = false
    } else if (reopen === 'backfill') {
      this.emptySettled = false
      this.waitingSettled = false
      this.missingCursorChecks = 0
    }
    if (this.inFlightAbort) {
      this.inFlightAbort.abort()
    }
    if (this.pendingSwap) {
      this.pendingSwap = false
      void removePendingSwapArtifactsAsync(this.dbPath)
      this.backoff()
      this.onResume?.()
    }
  }

  /** Stops any in-flight background process on shutdown without discarding a verified pending swap. */
  stop(): void {
    this.inFlightAbort?.abort()
  }

  private isSettledOrBlocked(): boolean {
    return (
      this.done ||
      this.emptySettled ||
      this.waitingSettled ||
      this.lowDiskSkipped ||
      this.pendingSwap ||
      this.inFlightAbort !== undefined ||
      this.stopped.aborted ||
      this.attemptsThisLaunch >= this.maxAttemptsPerLaunch ||
      performance.now() < this.retryAt
    )
  }

  /** Cheap O(1) meta/rowid eligibility check; settles once done, empty, waiting, or cursors absent. */
  async checkEligibility(): Promise<boolean> {
    if (this.isSettledOrBlocked() || this.missingCursorChecks >= 2) {
      return false
    }
    if (this.ready) {
      return true
    }
    const state = await this.writer.maintain({ kind: 'vacuum-compaction-state' })
    if (
      !state ||
      typeof state !== 'object' ||
      !('kind' in state) ||
      state.kind !== 'vacuum-compaction-state'
    ) {
      throw new Error('journal writer returned no vacuum compaction state')
    }
    if (state.eligibility.status === 'done') {
      this.done = true
      return false
    }
    if (state.eligibility.status === 'empty') {
      this.emptySettled = true
      return false
    }
    if (state.eligibility.status === 'missing-cursors') {
      this.missingCursorChecks++
      return false
    }
    this.missingCursorChecks = 0
    if (state.eligibility.status === 'waiting') {
      this.waitingSettled = true
      return false
    }
    if (state.eligibility.status === 'ready') {
      this.ready = true
      return true
    }
    return false
  }

  /** Runs background read-only compaction once the store stays uninterruptedly idle. */
  async runWhenIdle(): Promise<void> {
    if (this.isSettledOrBlocked() || this.activity.isActive) {
      return
    }
    if (!this.ready) {
      try {
        const eligible = await this.checkEligibility()
        if (!eligible || this.stopped.aborted || this.activity.isActive) {
          return
        }
      } catch (error) {
        if (!this.stopped.aborted) {
          this.onError(error)
        }
        return
      }
    }
    const quiet = await this.activity.waitForQuiet(this.idleQuiesceMs, this.stopped)
    if (!quiet || this.stopped.aborted || this.activity.isActive || this.pendingSwap) {
      return
    }

    const startEpoch = this.mutationEpoch
    let compactPath: string | undefined
    let runAbort: AbortController | undefined
    try {
      const prepared = await this.writer.prepareVacuumSnapshot()
      if (this.stopped.aborted || this.mutationEpoch !== startEpoch) {
        return
      }
      if (prepared.status === 'already-done') {
        this.done = true
        return
      }
      if (prepared.status === 'not-ready') {
        this.ready = false
        return
      }
      if (prepared.status === 'low-disk') {
        this.lowDiskSkipped = true
        return
      }
      if (prepared.status === 'busy') {
        this.backoff()
        return
      }

      this.attemptsThisLaunch++
      runAbort = new AbortController()
      this.inFlightAbort = runAbort
      const doneStamp = new Date().toISOString()
      const signal = AbortSignal.any([this.stopped, runAbort.signal])
      const outcome: JournalVacuumWorkerOutcome = await this.runWorker({
        sourcePath: this.dbPath,
        runId: ++this.runCounter,
        doneStamp,
        expectedStatRevision: prepared.statRevision,
        signal
      })

      if (
        outcome.status !== 'done' ||
        signal.aborted ||
        this.stopped.aborted ||
        this.mutationEpoch !== startEpoch
      ) {
        if (outcome.status === 'done') {
          await removeDatabaseWithSidecarsAsync(outcome.compactPath)
        }
        if (!this.stopped.aborted) {
          this.backoff()
        }
        return
      }

      compactPath = outcome.compactPath
      const staged = await this.writer.stageVacuumSnapshot({
        compactPath,
        doneStamp,
        compactSize: outcome.compactSize,
        beforeBytes: prepared.beforeBytes,
        commitRevision: prepared.commitRevision,
        dataVersion: prepared.dataVersion,
        fileRevision: { ...prepared.statRevision, changeCounter: outcome.changeCounter },
        logicalRevision: outcome.logicalRevision
      })
      compactPath = undefined
      if (!staged || signal.aborted || this.stopped.aborted || this.mutationEpoch !== startEpoch) {
        if (staged) {
          await removePendingSwapArtifactsAsync(this.dbPath)
        }
        if (!this.stopped.aborted) {
          this.backoff()
        }
        return
      }
      this.pendingSwap = true
    } catch (error) {
      if (compactPath) {
        await removeDatabaseWithSidecarsAsync(compactPath)
      }
      if (!this.pendingSwap) {
        await removePendingSwapArtifactsAsync(this.dbPath)
      }
      this.backoff()
      if (!this.stopped.aborted) {
        this.onError(error)
      }
    } finally {
      if (runAbort && this.inFlightAbort === runAbort) {
        this.inFlightAbort = undefined
        if (!this.pendingSwap && !this.stopped.aborted) {
          this.onResume?.()
        }
      }
    }
  }

  private backoff(): void {
    this.retryAt = performance.now() + this.retryDelayMs
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_BACKOFF_MS)
  }
}
