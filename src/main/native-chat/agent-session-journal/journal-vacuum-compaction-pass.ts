import { renameSync } from 'node:fs'
import { dirname } from 'node:path'
import type { JournalSqlActivity } from './journal-sql-activity'
import type { JournalSqlOwner } from './journal-sql-owner'
import {
  fsyncDirectory,
  journalDomainCompactionTempPath,
  removeDatabaseWithSidecars
} from './database/journal-domain-vacuum-files'
import {
  JOURNAL_PENDING_COMPACT_FILE,
  journalDomainPendingCompactPath,
  removePendingSwapArtifacts,
  writePendingSwapManifest
} from './database/journal-domain-vacuum-manifest'
import {
  runBackgroundJournalVacuumWorker,
  type JournalVacuumWorkerOutcome
} from './journal-vacuum-worker-runner'

const MINUTE = 60_000
const DEFAULT_RETRY_BACKOFF_MS = 10 * MINUTE
const MAX_BACKOFF_MS = 60 * MINUTE
const DEFAULT_MAX_ATTEMPTS_PER_LAUNCH = 2
/** Uninterrupted idle dwell required before spawning the background read-only VACUUM INTO worker. */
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
  'maintain' | 'prepareVacuumSnapshot' | 'verifyVacuumSnapshot'
>

/**
 * Coordinates one-time post-backfill compaction from the maintenance owner:
 * (a) runs read-only `VACUUM INTO` in a background worker thread only while idle,
 * (b) aborts and discards immediately on any writer mutation (bounded per launch with backoff),
 * (c) stages a verified pending swap manifest for the next launch's pre-open atomic swap.
 */
export class JournalVacuumCompactionPass {
  private done = false
  private ready = false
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
  noteWriterMutation(): void {
    this.mutationEpoch++
    if (this.inFlightAbort) {
      this.inFlightAbort.abort()
    }
    if (this.pendingSwap) {
      this.pendingSwap = false
      try {
        removePendingSwapArtifacts(this.dbPath)
      } catch (error) {
        this.onError(error)
      }
      this.backoff()
      this.onResume?.()
    }
  }

  /** Stops any in-flight background worker on shutdown without discarding a verified pending swap. */
  stop(): void {
    this.inFlightAbort?.abort()
  }

  /** Cheap O(1) meta/rowid eligibility check; stops polling once done or cursors are absent. */
  async checkEligibility(): Promise<boolean> {
    if (
      this.done ||
      this.lowDiskSkipped ||
      this.pendingSwap ||
      this.inFlightAbort !== undefined ||
      this.stopped.aborted ||
      this.missingCursorChecks >= 2 ||
      this.attemptsThisLaunch >= this.maxAttemptsPerLaunch ||
      performance.now() < this.retryAt
    ) {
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
    if (state.eligibility.status === 'missing-cursors') {
      this.missingCursorChecks++
      return false
    }
    this.missingCursorChecks = 0
    if (state.eligibility.status === 'ready') {
      this.ready = true
      return true
    }
    return false
  }

  /** Runs background read-only compaction once the store stays uninterruptedly idle. */
  async runWhenIdle(): Promise<void> {
    if (
      this.done ||
      this.lowDiskSkipped ||
      this.pendingSwap ||
      this.inFlightAbort !== undefined ||
      this.stopped.aborted ||
      this.attemptsThisLaunch >= this.maxAttemptsPerLaunch ||
      performance.now() < this.retryAt ||
      this.activity.isActive
    ) {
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
      compactPath = journalDomainCompactionTempPath(this.dbPath, process.pid, ++this.runCounter)
      const doneStamp = new Date().toISOString()
      const signal = AbortSignal.any([this.stopped, runAbort.signal])
      const outcome: JournalVacuumWorkerOutcome = await this.runWorker({
        sourcePath: this.dbPath,
        compactPath,
        doneStamp,
        expectedFileRevision: prepared.fileRevision,
        signal
      })

      if (
        outcome.status !== 'done' ||
        signal.aborted ||
        this.stopped.aborted ||
        this.mutationEpoch !== startEpoch
      ) {
        this.cleanupTemp(compactPath)
        if (!this.stopped.aborted) {
          this.backoff()
        }
        return
      }

      const valid = await this.writer.verifyVacuumSnapshot(
        prepared.commitRevision,
        prepared.fileRevision
      )
      if (!valid || signal.aborted || this.stopped.aborted || this.mutationEpoch !== startEpoch) {
        this.cleanupTemp(compactPath)
        if (!this.stopped.aborted) {
          this.backoff()
        }
        return
      }

      const pendingPath = journalDomainPendingCompactPath(this.dbPath)
      removePendingSwapArtifacts(this.dbPath)
      renameSync(compactPath, pendingPath)
      compactPath = undefined
      fsyncDirectory(dirname(this.dbPath))
      writePendingSwapManifest(this.dbPath, {
        version: 1,
        compactFile: JOURNAL_PENDING_COMPACT_FILE,
        doneStamp,
        compactSize: outcome.compactSize,
        beforeBytes: prepared.beforeBytes,
        fileRevision: prepared.fileRevision,
        logicalRevision: outcome.logicalRevision
      })
      this.pendingSwap = true
    } catch (error) {
      if (compactPath) {
        this.cleanupTemp(compactPath)
      }
      if (!this.pendingSwap) {
        try {
          removePendingSwapArtifacts(this.dbPath)
        } catch {
          /* Best-effort cleanup; startup recovery also reaps unmanifested pending copies. */
        }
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

  private cleanupTemp(path: string): void {
    try {
      removeDatabaseWithSidecars(path)
    } catch {
      /* Best-effort cleanup; abandoned files are also reaped on next launch. */
    }
  }

  private backoff(): void {
    this.retryAt = performance.now() + this.retryDelayMs
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_BACKOFF_MS)
  }
}
