import { jsonBytes, REPLY_MAX_BYTES } from '../emulation/reply-sized-snapshot'
import type { PendingOutputRecord, TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import { clearsNormalScreen } from '../providers/checkpointing/daemon-drained-output-screen'

const PENDING_OUTPUT_MAX_BYTES = 2 * 1024 * 1024
const SEGMENT_MAX_BYTES = PENDING_OUTPUT_MAX_BYTES / 2
// Two are held per terminal; a truecolor screen can be far larger than its text.
const BASE_MAX_CHARS = 512 * 1024

/** `base` is the screen the records continue from; null when they continue the previous take. */
type Segment = { base: TerminalSnapshot | null; records: PendingOutputRecord[]; bytes: number }

const emptySegment = (base: TerminalSnapshot | null = null): Segment => ({
  base,
  records: [],
  bytes: 0
})

const clearsScrollback = ({ base, records }: Segment, next: Segment['base'] = null): boolean =>
  clearsNormalScreen(records, {
    before: base?.modes.alternateScreen,
    after: next?.modes.alternateScreen
  })

export class SessionPendingOutputBuffer {
  private older: Segment | null = null
  private newest = emptySegment()
  private droppedClear = false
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
    pendingOutputCleared?: boolean
  }): void {
    this.clear()
    this.newest.records = state.pendingOutputRecords.slice()
    for (const r of this.newest.records) {
      this.newest.bytes += r.kind === 'output' ? r.data.length : 8
    }
    this.seq = state.pendingOutputSeq
    this.overflowed = state.pendingOutputOverflowed
    this.droppedClear = state.pendingOutputCleared === true
  }

  /** Whether an overflow cleared the scrollback, so rows saved before it must not come back. */
  get overflowCleared(): boolean {
    return (
      this.overflowed && (this.droppedClear || this.olderClears() || clearsScrollback(this.newest))
    )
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
    this.droppedClear ||= this.olderClears()
    this.older = this.newest
    this.newest = emptySegment(this.readBase())
  }

  take(
    includeSnapshot: boolean,
    releasedHeldBytes: string,
    takeSnapshot: (besideBytes: () => number) => TerminalSnapshot | null,
    wantsOverflowTail = false
  ): TakePendingOutputResult {
    if (this.overflowed && !includeSnapshot) {
      // The full checkpoint this calls for may come later, so the kept output stays here for it.
      this.seq += 1
      return { records: [], seq: this.seq, overflowed: true, snapshot: null }
    }
    const snapshot = includeSnapshot
      ? takeSnapshot(() => jsonBytes([this.records, releasedHeldBytes]))
      : null
    const { records, overflowed, overflowCleared } = this
    const overflowTail = overflowed && wantsOverflowTail ? this.keptTail() : undefined
    this.clear()
    if (includeSnapshot || records.length > 0) {
      this.seq += 1
    }
    const taken: TakePendingOutputResult = {
      records: includeSnapshot
        ? releasedHeldBytes
          ? [{ kind: 'output', data: releasedHeldBytes }]
          : []
        : records,
      ...(includeSnapshot ? { drainedRecords: records } : {}),
      seq: this.seq,
      overflowed,
      ...(overflowed ? { overflowCleared } : {}),
      snapshot
    }
    const withTail = { ...taken, overflowTail }
    // An oversized reply is refused whole, and with it the snapshot.
    return overflowTail && jsonBytes(withTail) <= REPLY_MAX_BYTES ? withTail : taken
  }

  clear(): void {
    this.older = null
    this.newest = emptySegment()
    this.overflowed = false
    this.droppedClear = false
  }

  private olderClears(): boolean {
    return this.older !== null && clearsScrollback(this.older, this.newest.base)
  }

  /** Null when the screen is too large to hold or cannot be read; that part then has no known start. */
  private readBase(): TerminalSnapshot | null {
    try {
      const base = this.readScreen()
      return base && JSON.stringify(base).length <= BASE_MAX_CHARS ? base : null
    } catch (error) {
      console.warn('[history] screen capture failed:', error)
      return null
    }
  }

  private keptTail(): TakePendingOutputResult['overflowTail'] {
    const { older, newest } = this
    if (older?.base) {
      return { base: older.base, records: [...older.records, ...newest.records] }
    }
    // A base alone holds only the visible screen, less than the daemon's own.
    return newest.base && newest.records.length > 0
      ? { base: newest.base, records: newest.records }
      : undefined
  }
}
