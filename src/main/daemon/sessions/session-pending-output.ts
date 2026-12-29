import type { PendingOutputRecord, TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'

const PENDING_OUTPUT_MAX_BYTES = 2 * 1024 * 1024
const SEGMENT_MAX_BYTES = PENDING_OUTPUT_MAX_BYTES / 2

/** `base` is the screen the records continue from; null when they continue the previous take. */
type Segment = { base: TerminalSnapshot | null; records: PendingOutputRecord[]; bytes: number }

const emptySegment = (base: TerminalSnapshot | null = null): Segment => ({
  base,
  records: [],
  bytes: 0
})

export class SessionPendingOutputBuffer {
  private older: Segment | null = null
  private newest = emptySegment()
  overflowed = false
  seq = 0

  /** `readScreen` must already include every recorded entry. */
  constructor(private readonly readScreen: () => TerminalSnapshot | null) {}

  /** Everything since the last take; empty once some of it was dropped. */
  get records(): PendingOutputRecord[] {
    return this.overflowed ? [] : [...(this.older?.records ?? []), ...this.newest.records]
  }

  hydrate(state: {
    pendingOutputRecords: readonly PendingOutputRecord[]
    pendingOutputSeq: number
    pendingOutputOverflowed: boolean
  }): void {
    this.clear()
    this.newest.records = state.pendingOutputRecords.slice()
    for (const r of this.newest.records) {
      this.newest.bytes += r.kind === 'output' ? r.data.length : 8
    }
    this.seq = state.pendingOutputSeq
    this.overflowed = state.pendingOutputOverflowed
  }

  record(entry: PendingOutputRecord): void {
    const { records } = this.newest
    const last = records.at(-1)
    if (entry.kind === 'output' && last?.kind === 'output' && last.data.length < 64 * 1024) {
      last.data += entry.data
    } else {
      records.push(entry)
    }
    this.newest.bytes += entry.kind === 'output' ? entry.data.length : 8
    if (this.newest.bytes < SEGMENT_MAX_BYTES) {
      return
    }
    // Drop a whole segment: the next one starts from a known screen, never inside an escape or a color.
    this.overflowed ||= this.older !== null
    this.older = this.newest
    this.newest = emptySegment(this.readScreen())
  }

  take(
    includeSnapshot: boolean,
    releasedHeldBytes: string,
    takeSnapshot: () => TerminalSnapshot | null
  ): TakePendingOutputResult {
    if (this.overflowed && !includeSnapshot) {
      // The full checkpoint this calls for may come later, so the kept output stays here for it.
      this.seq += 1
      return { records: [], seq: this.seq, overflowed: true, snapshot: null }
    }
    const snapshot = includeSnapshot ? takeSnapshot() : null
    const { records, overflowed } = this
    const overflowTail = overflowed ? this.keptTail() : undefined
    this.clear()
    if (includeSnapshot || records.length > 0) {
      this.seq += 1
    }
    return {
      records: includeSnapshot
        ? releasedHeldBytes
          ? [{ kind: 'output', data: releasedHeldBytes }]
          : []
        : records,
      ...(includeSnapshot ? { drainedRecords: records } : {}),
      ...(overflowTail ? { overflowTail } : {}),
      seq: this.seq,
      overflowed,
      snapshot
    }
  }

  clear(): void {
    this.older = null
    this.newest = emptySegment()
    this.overflowed = false
  }

  private keptTail(): TakePendingOutputResult['overflowTail'] {
    const { older, newest } = this
    if (older?.base) {
      return { base: older.base, records: [...older.records, ...newest.records] }
    }
    return newest.base ? { base: newest.base, records: newest.records } : undefined
  }
}
