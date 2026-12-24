import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlMaintenance } from './journal-sql-maintenance'

const RECLAIM_STEPS_PER_TICK = 1024
const SWEEP_RETRY_MAX_TICKS = 60

/** Tracks whether periodic background maintenance has real work to do so idle SQL workers can exit. */
export class JournalMaintenanceIdleGate {
  private compactionCompletedAt: number | null | undefined
  private reclaimNeeded = true
  private retiredNeeded = true
  private forgottenNeeded = true
  private forgottenFailures = 0
  private forgottenSkipTicks = 0
  private lastMutationGeneration = -1

  constructor(private readonly compactionIntervalMs: number) {}

  markDirty(): void {
    this.reclaimNeeded = true
    this.retiredNeeded = true
    this.forgottenNeeded = true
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
    return this.retiredNeeded || this.forgottenNeeded
  }

  get needsRetiredSweep(): boolean {
    return this.retiredNeeded
  }

  recordRetiredSweep(failed: boolean): void {
    this.retiredNeeded = failed
  }

  takeForgottenSweep(periodicTick: boolean): boolean {
    if (!this.forgottenNeeded) {
      return false
    }
    if (this.forgottenSkipTicks > 0) {
      if (periodicTick) {
        this.forgottenSkipTicks -= 1
      }
      return false
    }
    return true
  }

  recordForgottenSweep(outcome: 'done' | 'slept' | 'failed'): void {
    if (outcome === 'done') {
      this.forgottenNeeded = false
      this.forgottenFailures = 0
      this.forgottenSkipTicks = 0
      return
    }
    this.forgottenNeeded = true
    if (outcome === 'slept') {
      this.forgottenSkipTicks = 0
      return
    }
    this.forgottenFailures += 1
    this.forgottenSkipTicks =
      Math.min(2 ** Math.min(this.forgottenFailures - 1, 6), SWEEP_RETRY_MAX_TICKS) - 1
  }

  recordSweep(failed: boolean): void {
    this.recordRetiredSweep(failed)
    this.recordForgottenSweep(failed ? 'failed' : 'done')
  }

  noteDeletion(): void {
    this.forgottenFailures = 0
    this.forgottenSkipTicks = 0
    this.forgottenNeeded = true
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
