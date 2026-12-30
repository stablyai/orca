import { createHash } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import type { JournalLifecycleIdentityMutationInput } from '../../agent-session-journal/writing/journal-lifecycle-mutation'
import {
  createHistoryCatchUpBatch,
  HistoryCatchUpGroup,
  HISTORY_CATCH_UP_MAX_BYTES,
  HISTORY_CATCH_UP_MAX_OPERATIONS,
  type ExpectedHistoryItem,
  type HistoryCatchUpBatchEntry,
  type HistoryCatchUpPlan
} from './structured-agent-session-history-catch-up-batch'

type Batch = ReturnType<typeof createHistoryCatchUpBatch>

/** What one import stages across all its commits: memory stays bounded, however long the run. */
export const HISTORY_CATCH_UP_MAX_IMPORT_ROWS = 16 * HISTORY_CATCH_UP_MAX_OPERATIONS
export const HISTORY_CATCH_UP_MAX_IMPORT_BYTES = 4 * HISTORY_CATCH_UP_MAX_BYTES

/** Staged bytes between turns, so staging a long import never holds main for more than a slice. */
const STAGED_BYTES_PER_TURN = 1024 * 1024

const tooLarge = (error: unknown): boolean =>
  error instanceof Error && error.message === 'too-large'

class HistoryCatchUpBatches {
  private readonly seed: (batch: Batch) => void
  private readonly revisions?: 'latest'
  private current: Batch
  private readonly batches: Batch[]
  private seeded: number
  // Bytes in the commits already full, and what the import had staged at the last turn.
  private closed = 0
  private turnAt = 0
  private staged = 0

  constructor(seed: (batch: Batch) => void, revisions?: 'latest') {
    this.seed = seed
    this.revisions = revisions
    this.current = this.open()
    this.batches = [this.current]
    this.seeded = this.current.bytes
  }

  get size(): number {
    return this.staged
  }

  push(mutation: JournalLifecycleIdentityMutationInput): void {
    this.stage((batch) => batch.push(mutation), 1)
  }

  revise(
    mutation: JournalLifecycleIdentityMutationInput,
    expected: Omit<ExpectedHistoryItem, 'key'>
  ): void {
    this.stage((batch) => batch.revise(mutation, expected), 1)
  }

  pushGroup(entries: readonly HistoryCatchUpBatchEntry[] | HistoryCatchUpGroup): number {
    const group = HistoryCatchUpGroup.prepare(entries)
    const { size, bytes } = HistoryCatchUpGroup.measure(group)
    const prepared = entries instanceof HistoryCatchUpGroup
    if (
      prepared &&
      (this.staged + size > HISTORY_CATCH_UP_MAX_IMPORT_ROWS ||
        this.total() + bytes > HISTORY_CATCH_UP_MAX_IMPORT_BYTES)
    ) {
      throw new Error('history-import-full')
    }
    if (size) {
      this.stage((batch) => batch.pushGroup(group), size, prepared)
    }
    return this.batches.length - 1
  }

  /** A turn once a slice is staged; call between entries. */
  async pause(): Promise<void> {
    if (this.total() - this.turnAt >= STAGED_BYTES_PER_TURN) {
      this.turnAt = this.total()
      await setImmediate()
    }
  }

  /** `head` names the import (not its rows: each commit's own staged content does), so a retry of
   *  the same rows reuses each settlement. One commit is finished per turn. */
  async finish(
    settlementPrefix: string,
    head: unknown,
    finalPrefix?: string,
    toolTurns?: HistoryCatchUpPlan['toolTurns']
  ): Promise<HistoryCatchUpPlan[]> {
    const digest = createHash('sha256').update(JSON.stringify(head)).digest('hex')
    const plans: HistoryCatchUpPlan[] = []
    const lastIndex = this.batches.length - 1
    for (let index = 0; index < this.batches.length; index++) {
      const batch = this.batches[index]!
      if (index > 0) {
        await setImmediate()
      }
      const prefix = finalPrefix && index === lastIndex ? finalPrefix : settlementPrefix
      plans.push(
        batch.finish(
          `${prefix}:${index}`,
          [digest, index, batch.contentDigest()],
          index === lastIndex ? toolTurns : undefined
        )
      )
    }
    return plans
  }

  private open(): Batch {
    const batch = createHistoryCatchUpBatch(this.revisions)
    this.seed(batch)
    return batch
  }

  private total(): number {
    return this.closed + this.current.bytes
  }

  private stage(put: (batch: Batch) => void, count: number, prepared = false): void {
    try {
      put(this.current)
    } catch (error) {
      // A full commit starts the next; one entry too large for an empty commit still fails.
      if (!tooLarge(error) || this.current.bytes === this.seeded) {
        throw error
      }
      const next = this.open()
      const seedBytes = next.bytes
      put(next)
      if (prepared && this.total() + next.bytes > HISTORY_CATCH_UP_MAX_IMPORT_BYTES) {
        throw new Error('history-import-full')
      }
      this.closed += this.current.bytes
      this.current = next
      this.seeded = seedBytes
      this.batches.push(this.current)
    }
    this.staged += count
    // Past it the import is skipped whole, as one past a single commit's bound was before.
    if (this.total() > HISTORY_CATCH_UP_MAX_IMPORT_BYTES) {
      throw new Error('too-large')
    }
  }
}

/**
 * An import past one commit's bound, split into commits that each stay inside it and land in
 * order. `seed` stages what every commit needs first (the items the import's rows depend on).
 */
export function createHistoryCatchUpBatches(seed: (batch: Batch) => void, revisions?: 'latest') {
  return new HistoryCatchUpBatches(seed, revisions)
}
