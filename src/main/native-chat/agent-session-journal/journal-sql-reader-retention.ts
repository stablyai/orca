import type { JournalReaderAdmissionStats } from './journal-sql-reader-admission'

export type JournalReaderRetention = JournalReaderAdmissionStats & {
  /** Charged reply bytes readers posted that main has not consumed. */
  outstandingBytes: number
}

type RetentionSource = { retention(): JournalReaderRetention }

const pools = new Set<WeakRef<RetentionSource>>()

export function trackJournalReaderRetention(pool: RetentionSource): void {
  pools.add(new WeakRef(pool))
}

export type ReplacedReaderTotals = {
  receivedBytes: number
  consumedBytes: number
  creditWaitsExpired: number
}

export type ReaderSlotRetentionStats = JournalReaderAdmissionStats & { unreleasedBytes: number }

function addRetentionStats(total: JournalReaderRetention, stats: JournalReaderRetention): void {
  total.inFlight += stats.inFlight
  total.unconsumed += stats.unconsumed
  total.waiting += stats.waiting
  total.oldestWaitMs = Math.max(total.oldestWaitMs, stats.oldestWaitMs)
  total.receivedBytes += stats.receivedBytes
  total.consumedBytes += stats.consumedBytes
  total.creditWaitsExpired += stats.creditWaitsExpired
  total.outstandingBytes += stats.outstandingBytes
}

export function sumPoolReaderRetention(
  state: {
    slots: readonly { admissionStats(): ReaderSlotRetentionStats }[]
    replaced: ReplacedReaderTotals
  },
  outstandingBytes: number
): JournalReaderRetention {
  const total: JournalReaderRetention = {
    inFlight: 0,
    unconsumed: 0,
    waiting: 0,
    oldestWaitMs: 0,
    ...state.replaced,
    outstandingBytes
  }
  for (const slot of state.slots) {
    const stats = slot.admissionStats()
    addRetentionStats(total, { ...stats, outstandingBytes: stats.unreleasedBytes })
  }
  return total
}

/** Every open reader pool, summed; read on the diagnostics sampler's cadence. */
export function readJournalReaderRetention(): JournalReaderRetention {
  const total: JournalReaderRetention = {
    inFlight: 0,
    unconsumed: 0,
    waiting: 0,
    oldestWaitMs: 0,
    receivedBytes: 0,
    consumedBytes: 0,
    creditWaitsExpired: 0,
    outstandingBytes: 0
  }
  for (const ref of pools) {
    const pool = ref.deref()
    if (!pool) {
      pools.delete(ref)
      continue
    }
    addRetentionStats(total, pool.retention())
  }
  return total
}
