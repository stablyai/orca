import { JOURNAL_SQL_READERS, MAX_TOTAL_JOURNAL_SQL_READERS } from './journal-sql-reader-requests'
import type { ReplacedReaderTotals } from './journal-sql-reader-retention'
import type { ReaderSlot } from './journal-sql-reader-slot'

export type { ReplacedReaderTotals }

/** Keep one reader warm during active chat reads; retire burst readers after 30s and the last idle warm reader after 2m so the hosted UtilityProcess can exit. */
export const MIN_WARM_JOURNAL_SQL_READERS = 1
export const IDLE_BURST_READER_TTL_MS = 30_000
export const IDLE_WARM_READER_TTL_MS = 2 * 60_000

/** Schedules one-shot retirement of excess idle burst reader slots while preserving one warm reader. */
export class JournalSqlReaderBurstShrink {
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly onShrink: () => boolean,
    private readonly ttlMs = IDLE_BURST_READER_TTL_MS
  ) {}

  schedule(): void {
    this.clear()
    this.timer = setTimeout(() => {
      this.timer = undefined
      if (this.onShrink()) {
        this.schedule()
      }
    }, this.ttlMs)
    this.timer.unref?.()
  }

  /** Arm the shrink timer if not already running, without resetting an in-progress countdown. */
  ensureScheduled(): void {
    if (this.timer === undefined) {
      this.schedule()
    }
  }

  clear(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
  }
}

/** Coordinates 30s burst-reader shrinking and 2m full idle retirement so the hosted UtilityProcess can exit. */
export class JournalSqlReaderIdleShrink {
  private readonly burst: JournalSqlReaderBurstShrink
  private readonly warm: JournalSqlReaderBurstShrink

  constructor(
    callbacks: { onBurstShrink: () => boolean; onWarmShrink: () => boolean },
    burstTtlMs = IDLE_BURST_READER_TTL_MS,
    warmTtlMs = IDLE_WARM_READER_TTL_MS
  ) {
    this.burst = new JournalSqlReaderBurstShrink(callbacks.onBurstShrink, burstTtlMs)
    this.warm = new JournalSqlReaderBurstShrink(callbacks.onWarmShrink, warmTtlMs)
  }

  onSlotUsed(slotCount: number, slotIndex: number, minWarm = MIN_WARM_JOURNAL_SQL_READERS): void {
    if (slotCount > minWarm) {
      // Only burst-slot usage extends the burst TTL; steady warm-slot reads must not starve excess reader retirement.
      if (slotIndex >= minWarm) {
        this.burst.schedule()
      } else {
        this.burst.ensureScheduled()
      }
    }
    this.warm.schedule()
  }

  clear(): void {
    this.burst.clear()
    this.warm.clear()
  }
}

export type RetiringReaderSlots = Map<ReaderSlot, Promise<void>>

export type ReaderPoolSlotsState = {
  slots: ReaderSlot[]
  retiring: RetiringReaderSlots
  replaced: ReplacedReaderTotals
}

export function createReaderPoolSlotsState(): ReaderPoolSlotsState {
  return {
    slots: [],
    retiring: new Map(),
    replaced: { receivedBytes: 0, consumedBytes: 0, creditWaitsExpired: 0 }
  }
}

export function createReaderPoolIdleShrink(
  state: ReaderPoolSlotsState,
  isOpen: () => boolean,
  getReservations: () => {
    forkSlot?: ReaderSlot
    conversionSlot?: ReaderSlot
    conversionReserved?: boolean
  },
  onRetire: (slot: ReaderSlot) => void
): JournalSqlReaderIdleShrink {
  return new JournalSqlReaderIdleShrink({
    onBurstShrink: () =>
      isOpen() &&
      shrinkIdleBurstReaders(state, getReservations(), MIN_WARM_JOURNAL_SQL_READERS, onRetire),
    onWarmShrink: () => isOpen() && shrinkIdleBurstReaders(state, getReservations(), 0, onRetire)
  })
}

export function activeRetiringReaders(retiring: RetiringReaderSlots): number {
  let count = 0
  for (const slot of retiring.keys()) {
    if (!slot.hasExited) {
      count += 1
    }
  }
  return count
}

export function prepareSourceReaderRecycle(
  state: ReaderPoolSlotsState,
  busy: boolean,
  onRetire?: (slot: ReaderSlot) => void
): boolean {
  const { slots, retiring, replaced } = state
  retireFailedJournalReaderSlots(slots, replaced, retiring, onRetire)
  if (
    busy ||
    activeRetiringReaders(retiring) > 0 ||
    slots.some((slot) => slot.pendingCount !== 0)
  ) {
    return false
  }
  retireAllJournalReaderSlots(slots, replaced, retiring)
  return true
}

export function canSpawnJournalReaderSlot(
  slots: readonly ReaderSlot[],
  retiring: RetiringReaderSlots,
  maxActive: number,
  maxTotal: number
): boolean {
  return slots.length < maxActive && slots.length + activeRetiringReaders(retiring) < maxTotal
}

export function acquireJournalReaderSlot(
  state: ReaderPoolSlotsState,
  reservations: {
    forkSlot?: ReaderSlot
    conversionSlot?: ReaderSlot
    forFork: boolean
    conversionReserved?: boolean
  },
  createSlot: () => ReaderSlot,
  onRetire?: (slot: ReaderSlot) => void
): ReaderSlot {
  const { slots, retiring, replaced } = state
  retireFailedJournalReaderSlots(slots, replaced, retiring, onRetire)
  const { forkSlot, conversionSlot, forFork, conversionReserved } = reservations
  let slot = slots
    .filter((candidate) => candidate !== forkSlot && (!forFork || candidate !== conversionSlot))
    .toSorted((a, b) => a.pendingCount - b.pendingCount)[0]
  if (
    (!slot || slot.pendingCount > 0) &&
    canSpawnJournalReaderSlot(slots, retiring, JOURNAL_SQL_READERS, MAX_TOTAL_JOURNAL_SQL_READERS)
  ) {
    slot = createSlot()
    slots.push(slot)
  }
  if (
    (!slot || slot.pendingCount > 0) &&
    forFork &&
    !conversionReserved &&
    conversionSlot &&
    conversionSlot !== forkSlot &&
    slots.includes(conversionSlot) &&
    conversionSlot.pendingCount === 0
  ) {
    onRetire?.(conversionSlot)
    slot = conversionSlot
  }
  if (!slot) {
    throw new Error(
      `journal SQL reader pool is at capacity (${slots.length} active, ${activeRetiringReaders(retiring)} retiring)`
    )
  }
  return slot
}

export function retireJournalReaderSlot(
  slots: ReaderSlot[],
  index: number,
  replaced: ReplacedReaderTotals,
  retiring: RetiringReaderSlots
): void {
  const [retired] = slots.splice(index, 1)
  const slot = retired!
  const stats = slot.admissionStats()
  replaced.receivedBytes += stats.receivedBytes
  replaced.consumedBytes += stats.consumedBytes
  replaced.creditWaitsExpired += stats.creditWaitsExpired
  const closed = slot.close()
  const remove = () => {
    if (retiring.get(slot) === closed) {
      retiring.delete(slot)
    }
  }
  void closed.then(remove, remove)
  retiring.set(slot, closed)
}

export function retireFailedJournalReaderSlots(
  slots: ReaderSlot[],
  replaced: ReplacedReaderTotals,
  retiring: RetiringReaderSlots,
  onRetire?: (slot: ReaderSlot) => void
): void {
  for (let index = slots.length - 1; index >= 0; index--) {
    const candidate = slots[index]!
    if (candidate.failed) {
      retireJournalReaderSlot(slots, index, replaced, retiring)
      onRetire?.(candidate)
    }
  }
}

export function retireAllJournalReaderSlots(
  slots: ReaderSlot[],
  replaced: ReplacedReaderTotals,
  retiring: RetiringReaderSlots
): void {
  for (let index = slots.length - 1; index >= 0; index--) {
    retireJournalReaderSlot(slots, index, replaced, retiring)
  }
}

export function shrinkIdleBurstReaders(
  state: ReaderPoolSlotsState,
  reservations: {
    forkSlot?: ReaderSlot
    conversionSlot?: ReaderSlot
    conversionReserved?: boolean
  },
  minWarm = MIN_WARM_JOURNAL_SQL_READERS,
  onRetire?: (slot: ReaderSlot) => void
): boolean {
  const { slots, retiring, replaced } = state
  const { forkSlot, conversionSlot, conversionReserved } = reservations
  const keepConversion = minWarm > 0 || conversionReserved
  const isReserved = (candidate: ReaderSlot) =>
    candidate === forkSlot || (keepConversion && candidate === conversionSlot)
  for (let index = slots.length - 1; index >= 0; index--) {
    const candidate = slots[index]!
    if (candidate.failed && candidate !== forkSlot && candidate.pendingCount === 0) {
      retireJournalReaderSlot(slots, index, replaced, retiring)
      onRetire?.(candidate)
    }
  }
  // Keep one idle reader warm once retiring slots consume pool headroom so warm shrink never wedges the pool.
  const keepWarm =
    activeRetiringReaders(retiring) >= MAX_TOTAL_JOURNAL_SQL_READERS - JOURNAL_SQL_READERS
      ? Math.max(minWarm, 1)
      : minWarm
  // An idle, unreserved conversionSlot still serves reads, so count it toward warm capacity while preferring to keep it.
  let idleAvailable = slots.filter(
    (candidate) =>
      !candidate.failed &&
      candidate !== forkSlot &&
      (!conversionReserved || candidate !== conversionSlot) &&
      candidate.pendingCount === 0
  ).length
  for (let index = slots.length - 1; index >= 0 && idleAvailable > keepWarm; index--) {
    const candidate = slots[index]!
    if (isReserved(candidate) || candidate.pendingCount > 0) {
      continue
    }
    retireJournalReaderSlot(slots, index, replaced, retiring)
    onRetire?.(candidate)
    idleAvailable -= 1
  }
  return slots.length > minWarm
}
