import { findFirstSeqAfter, type HeldRecord } from './provider-relay-spool-memory'

const KEPT_TAIL_CAP_BYTES = 1024 * 1024

/**
 * Lines kept to the spool file while a client is attached (an open item's floor) that it hasn't
 * acked: a detach reads what they open from here instead of the file. Without them it can't
 * say what is open, and the agent is never idle-stopped.
 */
export class SpoolKeptTail {
  private records: HeldRecord[]
  private bytes: number
  /** The last file record not held here; while the client hasn't acked it, this can't stand in. */
  private untailedThrough: number
  private readonly capBytes: number

  constructor(capBytes = KEPT_TAIL_CAP_BYTES) {
    this.capBytes = capBytes
    this.records = []
    this.bytes = 0
    this.untailedThrough = 0
  }

  wrote(record: HeldRecord, kept: boolean): void {
    if (!kept) {
      this.untailedThrough = Math.max(this.untailedThrough, record.seq)
      return
    }
    this.records.push(record)
    this.bytes += record.bytes
    let drop = 0
    const records = this.records
    const len = records.length
    while (this.bytes > this.capBytes && drop < len) {
      const dropped = records[drop]!
      this.bytes -= dropped.bytes
      this.untailedThrough = Math.max(this.untailedThrough, dropped.seq)
      drop++
    }
    if (drop > 0) {
      records.splice(0, drop)
    }
  }

  ackThrough(seq: number): void {
    const records = this.records
    const len = records.length
    if (len === 0) {
      return
    }
    let drop = 0
    while (drop < len && records[drop]!.seq <= seq) {
      this.bytes -= records[drop]!.bytes
      drop++
    }
    if (drop > 0) {
      records.splice(0, drop)
    }
  }

  /** These and `inMemory` after `seq`, in seq order; null when the file holds some that aren't here. */
  after(seq: number, inMemory: readonly HeldRecord[]): HeldRecord[] | null {
    if (this.untailedThrough > seq) {
      return null
    }
    const records = this.records
    const start = findFirstSeqAfter(records, seq)
    if (start >= records.length) {
      return inMemory.slice()
    }
    if (inMemory.length === 0) {
      return records.slice(start)
    }
    const merged = records.slice(start)
    for (const record of inMemory) {
      merged.push(record)
    }
    merged.sort((a, b) => a.seq - b.seq)
    return merged
  }
}
