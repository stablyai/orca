/** Acked entries are skipped by index and compacted in bulk, so per-line acks stay O(1). */
const COMPACT_MIN_ENTRIES = 1024

/**
 * What the spool file holds, as packed [seq, running byte total] pairs, so back-pressure counts only
 * unacked bytes and the bytes through any seq are found by binary search.
 */
export class SpoolFileIndex {
  private entries: number[]
  private head: number
  /** Running total of every entry added, and of those acked; their difference is unacked. */
  private total: number
  private ackedTotal: number
  /** Highest seq written to the file; 0 when there is no file. */
  lastSeq: number
  /** The client's ack as last applied; a replay treats rows at or below it as accounted for. */
  ackedThrough: number

  constructor() {
    this.entries = []
    this.head = 0
    this.total = 0
    this.ackedTotal = 0
    this.lastSeq = 0
    this.ackedThrough = 0
  }

  get unackedBytes(): number {
    return this.total - this.ackedTotal
  }

  add(seq: number, bytes: number): void {
    this.total += bytes
    this.entries.push(seq, this.total)
    this.lastSeq = seq
  }

  ackThrough(seq: number): void {
    this.ackedThrough = Math.max(this.ackedThrough, seq)
    const entries = this.entries
    const len = entries.length
    while (this.head < len && entries[this.head]! <= seq) {
      this.ackedTotal = entries[this.head + 1]!
      this.head += 2
    }
    if (this.head >= 2 * COMPACT_MIN_ENTRIES && this.head * 2 >= len) {
      const kept: number[] = []
      for (let at = this.head; at < len; at++) {
        kept.push(entries[at]!)
      }
      this.entries = kept
      this.head = 0
    }
  }

  /** Records a failed write never landed; only those still unacked are debited, as acks debited the rest. */
  drop(seqs: Set<number>): void {
    const kept: number[] = []
    const entries = this.entries
    const len = entries.length
    let previous = this.ackedTotal
    let total = this.ackedTotal
    for (let at = this.head; at < len; at += 2) {
      const entryTotal = entries[at + 1]!
      const bytes = entryTotal - previous
      previous = entryTotal
      const entrySeq = entries[at]!
      if (!seqs.has(entrySeq)) {
        total += bytes
        kept.push(entrySeq, total)
      }
    }
    this.entries = kept
    this.head = 0
    this.total = total
    // With nothing unacked left in the file, a replay has nothing to read from it.
    const lastSeqIndex = kept.length - 2
    this.lastSeq = lastSeqIndex >= 0 ? kept[lastSeqIndex]! : 0
  }

  /** Whether the file must hold this record whole; entries are in seq order, so this is a binary search. */
  has(seq: number): boolean {
    const entries = this.entries
    let low = this.head >>> 1
    let high = (entries.length >>> 1) - 1
    while (low <= high) {
      const mid = (low + high) >>> 1
      const at = entries[mid * 2]!
      if (at === seq) {
        return true
      }
      if (at < seq) {
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return false
  }

  /** Unacked bytes at or below `seq`: what an ack through it would free. */
  bytesThrough(seq: number): number {
    const entries = this.entries
    let low = this.head >>> 1
    let high = (entries.length >>> 1) - 1
    let through = this.ackedTotal
    while (low <= high) {
      const mid = (low + high) >>> 1
      if (entries[mid * 2]! <= seq) {
        through = entries[mid * 2 + 1]!
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return through - this.ackedTotal
  }

  /** How many records after `seq` the file must still hold whole. */
  countAfter(seq: number): number {
    if (Number.isNaN(seq)) {
      return 0
    }
    const entries = this.entries
    const totalPairs = entries.length >>> 1
    let low = this.head >>> 1
    let high = totalPairs - 1
    while (low <= high) {
      const mid = (low + high) >>> 1
      if (entries[mid * 2]! <= seq) {
        low = mid + 1
      } else {
        high = mid - 1
      }
    }
    return totalPairs - low
  }

  clear(): void {
    this.entries = []
    this.head = 0
    this.total = 0
    this.ackedTotal = 0
    this.lastSeq = 0
  }
}
