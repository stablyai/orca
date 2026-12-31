import type { ProviderRelayRecord } from '../protocol/daemon-provider-relay-protocol'

/**
 * Each record costs at least this much, in memory or in the file's queue and index, so a flood of
 * blank lines still reaches the cap.
 */
export const RECORD_OVERHEAD_BYTES = 64

/** `bytes` is what the record is charged in memory: its UTF-8 size plus a fixed overhead. */
export type HeldRecord = ProviderRelayRecord & { bytes: number }

/** Acked records are skipped by index and compacted in bulk, so per-line acks stay O(1). */
const MEMORY_COMPACT_MIN = 1024
const RELEASED_RECORD: HeldRecord = { seq: 0, line: '', bytes: 0 }

/** Counts entries strictly greater than `after` in an ascending sequence array. */
export function countSortedSeqsAfter(seqs: readonly number[], after: number): number {
  if (Number.isNaN(after)) {
    return 0
  }
  let low = 0
  let high = seqs.length - 1
  while (low <= high) {
    const mid = (low + high) >>> 1
    if (seqs[mid]! <= after) {
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return seqs.length - low
}

/** First index at or past `start` in a seq-ordered record array with `record.seq > after`, or `records.length`. */
export function findFirstSeqAfter(
  records: readonly ProviderRelayRecord[],
  after: number,
  start = 0
): number {
  const len = records.length
  if (Number.isNaN(after) || start >= len) {
    return len
  }
  let low = start > 0 ? start | 0 : 0
  let high = len - 1
  while (low <= high) {
    const mid = (low + high) >>> 1
    if (records[mid]!.seq <= after) {
      low = mid + 1
    } else {
      high = mid - 1
    }
  }
  return low
}

/**
 * The spool's in-memory records in seq order; `head` skips those already released. Running byte
 * totals make the size of any released prefix a binary search.
 */
export class SpoolMemory {
  records: HeldRecord[]
  head: number
  /** totals[i] is the bytes of records[0..i]; released bytes are totals[head - 1]. */
  private totals: number[]
  private readonly capBytes: number

  constructor(capBytes: number) {
    this.capBytes = capBytes
    this.records = []
    this.head = 0
    this.totals = []
  }

  get bytes(): number {
    const len = this.totals.length
    const total = len > 0 ? (this.totals[len - 1] ?? 0) : 0
    return total - this.released()
  }

  push(record: HeldRecord): void {
    this.records.push(record)
    const len = this.totals.length
    const prev = len > 0 ? (this.totals[len - 1] ?? 0) : 0
    this.totals.push(prev + record.bytes)
  }

  /** Drops records through `seq`; released lines go by count or by size, so a few huge lines can't outlive their ack. */
  releaseThrough(seq: number, clearRecords: boolean): void {
    const records = this.records
    const len = records.length
    let head = this.head | 0
    while (head < len && records[head]!.seq <= seq) {
      if (clearRecords) {
        records[head] = RELEASED_RECORD
      }
      head++
    }
    this.head = head
    if (head === len) {
      this.records = []
      this.totals = []
      this.head = 0
      return
    }
    const released = this.released()
    if (released >= this.capBytes / 2 || (head >= MEMORY_COMPACT_MIN && head * 2 >= len)) {
      const nextRecords: HeldRecord[] = []
      const nextTotals: number[] = []
      const totals = this.totals
      for (let i = head; i < len; i++) {
        nextRecords.push(records[i]!)
        nextTotals.push((totals[i] ?? 0) - released)
      }
      this.records = nextRecords
      this.totals = nextTotals
      this.head = 0
    }
  }

  /** Held bytes at or below `seq`: what releasing through it would free. */
  bytesThrough(seq: number): number {
    const records = this.records
    const totals = this.totals
    const released = this.released()
    let low = this.head | 0
    let high = records.length - 1
    let through = released
    while (low <= high) {
      const mid = (low + high) >>> 1
      if (records[mid]!.seq <= seq) {
        through = totals[mid] ?? through
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return through - released
  }

  /** Records after `seq`, or null when the file holds some of them (through `fileThrough`). */
  after(seq: number, fileThrough: number): HeldRecord[] | null {
    if (fileThrough > seq) {
      return null
    }
    const start = findFirstSeqAfter(this.records, seq, this.head | 0)
    return start >= this.records.length ? [] : this.records.slice(start)
  }

  /** Empties memory and returns what it held, in seq order. */
  takeAll(): HeldRecord[] {
    const held = this.head >= this.records.length ? [] : this.records.slice(this.head)
    this.records = []
    this.totals = []
    this.head = 0
    return held
  }

  /** Records a failed write didn't land rejoin memory in seq order. */
  merge(records: HeldRecord[]): void {
    const merged: HeldRecord[] = []
    for (const record of records) {
      merged.push(record)
    }
    const current = this.records
    const head = this.head | 0
    for (let i = head; i < current.length; i++) {
      merged.push(current[i]!)
    }
    merged.sort((left, right) => left.seq - right.seq)
    const nextTotals: number[] = []
    let total = 0
    for (const record of merged) {
      total += record.bytes
      nextTotals.push(total)
    }
    this.records = merged
    this.totals = nextTotals
    this.head = 0
  }

  private released(): number {
    const head = this.head | 0
    return head > 0 ? (this.totals[head - 1] ?? 0) : 0
  }
}
