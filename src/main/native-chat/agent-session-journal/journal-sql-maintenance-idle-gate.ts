import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlMaintenance } from './journal-sql-maintenance'

const RECLAIM_STEPS_PER_TICK = 1024
const SWEEP_RETRY_BASE_MS = 60_000
const SWEEP_RETRY_MAX_MS = 60 * 60_000

/** Tracks whether periodic background maintenance has real work to do so idle SQL workers can exit. */
export class JournalMaintenanceIdleGate {
  private compactionCompletedAt: number | null | undefined
  private reclaimNeeded = true
  private sweepNeeded = true
  private sweepFailures = 0
  private nextSweepAt = 0
  private lastMutationGeneration = -1

  constructor(private readonly compactionIntervalMs: number) {}

  markDirty(): void {
    this.reclaimNeeded = true
    this.sweepNeeded = true
  }

  syncMutationGeneration(generation: number | undefined): void {
    if (generation === undefined) {
      this.markDirty()
      return
    }
    if (generation !== this.lastMutationGeneration) {
      this.lastMutationGeneration = generation
      this.markDirty()
    }
  }

  get needsReclaim(): boolean {
    return this.reclaimNeeded
  }

  recordReclaim(more: boolean): void {
    this.reclaimNeeded = more
  }

  get needsSweep(): boolean {
    return this.sweepNeeded && (this.nextSweepAt === 0 || Date.now() >= this.nextSweepAt)
  }

  recordSweep(failed: boolean, now = Date.now()): void {
    if (!failed) {
      this.sweepNeeded = false
      this.sweepFailures = 0
      this.nextSweepAt = 0
      return
    }
    this.sweepNeeded = true
    this.sweepFailures += 1
    const waitMs = Math.min(
      SWEEP_RETRY_BASE_MS * 2 ** Math.min(this.sweepFailures - 1, 6),
      SWEEP_RETRY_MAX_MS
    )
    this.nextSweepAt = now + waitMs
  }

  recordSleptSweep(): void {
    this.sweepNeeded = true
    this.nextSweepAt = 0
  }

  noteDeletion(): void {
    this.sweepFailures = 0
    this.nextSweepAt = 0
    this.sweepNeeded = true
  }

  async runPeriodicPages(
    writer: Pick<JournalSqlOwner, 'maintain'>,
    pages: (
      operation: Extract<JournalSqlMaintenance, { kind: 'event-tail-prune' | 'page-reclaim' }>,
      limit?: number,
      onPage?: (page: { more: unknown }) => void
    ) => Promise<boolean>,
    isStopped: () => boolean
  ): Promise<boolean> {
    await this.runCompactionIfDue(writer, pages, isStopped)
    let sweepEmpty = false
    if (this.needsReclaim) {
      this.recordReclaim(
        await pages({ kind: 'page-reclaim' }, RECLAIM_STEPS_PER_TICK, (page) => {
          sweepEmpty = 'sweepEmpty' in page && page.sweepEmpty === true
        })
      )
    }
    return sweepEmpty
  }

  async runCompactionIfDue(
    writer: Pick<JournalSqlOwner, 'maintain'>,
    prunePages: (
      operation: Extract<JournalSqlMaintenance, { kind: 'event-tail-prune' }>
    ) => Promise<boolean>,
    isStopped: () => boolean
  ): Promise<void> {
    const now = Date.now()
    if (
      this.compactionCompletedAt !== undefined &&
      this.compactionCompletedAt !== null &&
      now - this.compactionCompletedAt < this.compactionIntervalMs
    ) {
      return
    }
    const state = await writer.maintain({ kind: 'compaction-state' })
    if (
      !state ||
      typeof state !== 'object' ||
      !('kind' in state) ||
      state.kind !== 'compaction-state'
    ) {
      throw new Error('journal writer returned no compaction state')
    }
    this.compactionCompletedAt = state.completedAt
    if (state.completedAt === null || now - state.completedAt >= this.compactionIntervalMs) {
      await prunePages({ kind: 'event-tail-prune', now })
      if (!isStopped()) {
        const completedAt = Date.now()
        await writer.maintain({ kind: 'compaction-complete', now: completedAt })
        this.compactionCompletedAt = completedAt
        this.reclaimNeeded = true
      }
    }
  }
}
