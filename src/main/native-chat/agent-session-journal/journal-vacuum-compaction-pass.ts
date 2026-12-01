import type { JournalSqlActivity } from './journal-sql-activity'
import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalVacuumCompactionResult } from './database/journal-domain-vacuum-compaction'

const MINUTE = 60_000
const MAX_BACKOFF_MS = 60 * MINUTE
const LOW_DISK_INITIAL_BACKOFF_MS = 10 * MINUTE
/** Uninterrupted idle dwell (< 1 periodic tick) required before running one-time compaction. */
export const DEFAULT_VACUUM_IDLE_QUIESCE_MS = 45_000

/**
 * Tracks eligibility for the one-time post-backfill `VACUUM INTO` + atomic swap from the
 * maintenance owner. Periodic ticks observe completion of both backfill cursors without blocking
 * live foreground typing, streaming, or chat opens; execution runs at shutdown once sessions and
 * readers are closed (or when explicitly triggered via `runWhenIdle`).
 */
export class JournalVacuumCompactionPass {
  private done = false
  private checked = false
  private readyRowId: number | undefined
  private lowDiskSkipped = false
  private retryAt = 0
  private retryDelayMs = MINUTE
  private lowDiskRetryDelayMs = LOW_DISK_INITIAL_BACKOFF_MS

  constructor(
    private readonly writer: Pick<JournalSqlOwner, 'maintain'>,
    private readonly activity: JournalSqlActivity,
    private readonly runCompaction: (options: {
      allowTrailingNewRows: boolean
      minCursorRowId?: number
    }) => Promise<JournalVacuumCompactionResult>,
    private readonly stopped: AbortSignal,
    private readonly onError: (error: unknown) => void,
    private readonly idleQuiesceMs = DEFAULT_VACUUM_IDLE_QUIESCE_MS
  ) {}

  get pendingShutdown(): boolean {
    return (
      !this.done &&
      !this.lowDiskSkipped &&
      this.readyRowId !== undefined &&
      performance.now() >= this.retryAt
    )
  }

  get needsShutdownCheck(): boolean {
    return !this.done && !this.lowDiskSkipped && !this.checked
  }

  get minCursorRowId(): number | undefined {
    return this.readyRowId
  }

  markDone(): void {
    this.done = true
  }

  /** Cheap O(1) meta/rowid eligibility check; no-ops once done. */
  async checkEligibility(options: { ignoreStopped?: boolean } = {}): Promise<boolean> {
    if (
      this.done ||
      (!options.ignoreStopped && this.stopped.aborted) ||
      performance.now() < this.retryAt
    ) {
      return false
    }
    if (this.readyRowId !== undefined) {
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
    this.checked = true
    if (state.status === 'done') {
      this.done = true
      return false
    }
    if (state.status === 'ready') {
      this.readyRowId = state.maxRowId
      return true
    }
    return false
  }

  /** Runs compaction only when the store stays completely idle for the quiet dwell window. */
  async runWhenIdle(): Promise<void> {
    if (
      this.done ||
      this.stopped.aborted ||
      this.readyRowId === undefined ||
      performance.now() < this.retryAt ||
      this.activity.isActive
    ) {
      return
    }
    const quiet = await this.activity.waitForQuiet(this.idleQuiesceMs, this.stopped)
    if (!quiet || this.stopped.aborted || this.activity.isActive) {
      return
    }
    try {
      const result = await this.runCompaction({
        allowTrailingNewRows: true,
        minCursorRowId: this.readyRowId
      })
      if (result.status === 'compacted' || result.status === 'already-done') {
        this.done = true
        return
      }
      if (result.status === 'not-ready') {
        this.readyRowId = undefined
        return
      }
      if (result.status === 'low-disk') {
        this.lowDiskSkipped = true
        this.retryAt = performance.now() + this.lowDiskRetryDelayMs
        this.lowDiskRetryDelayMs = Math.min(this.lowDiskRetryDelayMs * 2, MAX_BACKOFF_MS)
        return
      }
      if (
        this.stopped.aborted ||
        (result.status === 'busy' && result.reason === 'closed-or-compacting')
      ) {
        return
      }
      this.backoff()
    } catch (error) {
      this.backoff()
      if (!this.stopped.aborted) {
        this.onError(error)
      }
    }
  }

  private backoff(): void {
    this.retryAt = performance.now() + this.retryDelayMs
    this.retryDelayMs = Math.min(this.retryDelayMs * 2, MAX_BACKOFF_MS)
  }
}

export type JournalVacuumSwapHost = {
  readonly readOnly: boolean
  readonly isClosed: () => boolean
  readonly isActive: () => boolean
  readonly drainSessions: () => Promise<void>
  readonly hasSessions: () => boolean
  readonly suspendReaders: () => Promise<(() => void) | null>
  readonly compactVacuum: (options?: {
    allowTrailingNewRows?: boolean
    minCursorRowId?: number
    now?: number
  }) => Promise<JournalVacuumCompactionResult>
}

/** Coordinates session draining, reader suspension, and serialized writer swap on a live store. */
export async function runQuiescedJournalVacuumCompaction(
  host: JournalVacuumSwapHost,
  options: { allowTrailingNewRows?: boolean; minCursorRowId?: number; now?: number } = {}
): Promise<JournalVacuumCompactionResult> {
  if (host.readOnly || host.isClosed()) {
    return { status: 'busy', reason: 'closed-or-compacting' }
  }
  if (host.isActive() || host.hasSessions()) {
    return { status: 'busy', reason: 'active-session' }
  }
  await host.drainSessions()
  if (host.isClosed() || host.isActive() || host.hasSessions()) {
    return { status: 'busy', reason: 'active-session' }
  }
  const releaseReaders = await host.suspendReaders()
  if (!releaseReaders) {
    return { status: 'busy', reason: 'active-readers' }
  }
  try {
    if (host.isClosed() || host.isActive() || host.hasSessions()) {
      return { status: 'busy', reason: 'active-session' }
    }
    return await host.compactVacuum(options)
  } finally {
    releaseReaders()
  }
}

/** Runs deferred one-time compaction during store shutdown once sessions and readers are closed. */
export async function runShutdownJournalVacuumCompaction(
  pass: JournalVacuumCompactionPass | undefined,
  compactVacuum: JournalVacuumSwapHost['compactVacuum'],
  onError: (error: unknown) => void
): Promise<void> {
  if (!pass) {
    return
  }
  try {
    if (pass.needsShutdownCheck) {
      await pass.checkEligibility({ ignoreStopped: true })
    }
    if (!pass.pendingShutdown) {
      return
    }
    const result = await compactVacuum({
      allowTrailingNewRows: true,
      minCursorRowId: pass.minCursorRowId
    })
    if (result.status === 'compacted' || result.status === 'already-done') {
      pass.markDone()
    }
  } catch (error) {
    onError(error)
  }
}
