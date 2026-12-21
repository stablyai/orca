import type { ReaderSlot } from './journal-sql-reader-slot'

// Let the first periodic maintenance pass reuse one reader, then release the utility host.
export const MIN_WARM_JOURNAL_SQL_READERS = 1
export const IDLE_BURST_READER_TTL_MS = 15_000
export const IDLE_WARM_READER_TTL_MS = 75_000

/** A busy second reader must not keep the third and fourth readers alive. */
export class JournalSqlReaderIdleShrink {
  private readonly burstUntil = new WeakMap<ReaderSlot, number>()
  private warmUntil = 0
  private scheduledAt = 0
  private timer: NodeJS.Timeout | undefined

  constructor(
    private readonly slots: readonly ReaderSlot[],
    private readonly tryRetire: (index: number, fullyIdle: boolean) => void
  ) {}

  onSlotUsed(slot: ReaderSlot): void {
    const now = performance.now()
    const deadline = now + IDLE_BURST_READER_TTL_MS
    this.burstUntil.set(slot, deadline)
    this.warmUntil = now + IDLE_WARM_READER_TTL_MS
    this.schedule(this.slots.length > MIN_WARM_JOURNAL_SQL_READERS ? deadline : this.warmUntil)
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }

  private schedule(at: number): void {
    if (this.timer && this.scheduledAt <= at) {
      return
    }
    this.clear()
    this.scheduledAt = at
    this.timer = setTimeout(() => this.shrink(), Math.ceil(at - performance.now()))
    this.timer.unref()
  }

  private shrink(): void {
    this.timer = undefined
    const now = performance.now()
    const fullyIdle = now >= this.warmUntil
    const keep = fullyIdle ? 0 : MIN_WARM_JOURNAL_SQL_READERS
    let next = this.warmUntil
    for (let index = this.slots.length - 1; index >= 0 && this.slots.length > keep; index--) {
      const deadline = this.burstUntil.get(this.slots[index]!) ?? 0
      if (!fullyIdle && deadline > now) {
        next = Math.min(next, deadline)
      } else {
        this.tryRetire(index, fullyIdle)
      }
    }
    if (this.slots.length === 0) {
      return
    }
    // Retry busy and reserved slots even when no new requests arrive.
    if (fullyIdle) {
      this.schedule(now + IDLE_BURST_READER_TTL_MS)
    } else if (this.slots.length > keep) {
      this.schedule(Math.min(next, now + IDLE_BURST_READER_TTL_MS))
    } else {
      this.schedule(this.warmUntil)
    }
  }
}

export type ReplacedReaderTotals = {
  receivedBytes: number
  consumedBytes: number
  creditWaitsExpired: number
}

export function retireJournalReaderSlot(
  slots: ReaderSlot[],
  index: number,
  replaced: ReplacedReaderTotals,
  retiring: Set<Promise<void>>
): void {
  const [retired] = slots.splice(index, 1)
  const stats = retired!.admissionStats()
  replaced.receivedBytes += stats.receivedBytes
  replaced.consumedBytes += stats.consumedBytes
  replaced.creditWaitsExpired += stats.creditWaitsExpired
  const closed = retired!.close().finally(() => retiring.delete(closed))
  retiring.add(closed)
}
