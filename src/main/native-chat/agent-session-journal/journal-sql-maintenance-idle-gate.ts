import type { JournalSqlOwner } from './journal-sql-owner'
import type { JournalSqlMaintenance } from './journal-sql-maintenance'

/** Tracks whether periodic background maintenance has real work to do so idle SQL workers can exit. */
export class JournalMaintenanceIdleGate {
  private compactionCompletedAt: number | null | undefined
  private reclaimNeeded = true
  private sweepNeeded = true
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
    return this.sweepNeeded
  }

  recordSweep(failed: boolean): void {
    this.sweepNeeded = failed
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
