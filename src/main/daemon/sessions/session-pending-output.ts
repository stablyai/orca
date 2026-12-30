import { jsonBytes, REPLY_MAX_BYTES } from '../emulation/reply-sized-snapshot'
import type { PendingOutputRecord, TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../protocol/terminal-snapshot'
import {
  clearsNormalScreen,
  switchesScreen,
  unfinishedSequence
} from '../providers/checkpointing/daemon-drained-output-screen'

const PENDING_OUTPUT_MAX_BYTES = 2 * 1024 * 1024
const SEGMENT_MAX_BYTES = PENDING_OUTPUT_MAX_BYTES / 2
// Two are held per terminal; a truecolor screen can be far larger than its text.
const BASE_MAX_CHARS = 512 * 1024

/** `base` is the screen the records continue from; null when they continue the previous take. */
type Segment = {
  base: TerminalSnapshot | null
  startsInAlternate?: boolean
  /** An escape sequence that the output before the records left unfinished. */
  lead: string
  records: PendingOutputRecord[]
  bytes: number
}

const emptySegment = (
  base: TerminalSnapshot | null = null,
  lead = '',
  startsInAlternate?: boolean
): Segment => ({
  base,
  startsInAlternate,
  lead,
  records: [],
  bytes: 0
})

const leadAfter = ({ lead, records }: Segment): string => {
  let text = lead
  for (const record of records.slice(-4)) {
    text = record.kind === 'output' ? unfinishedSequence(text) + record.data : text
  }
  return unfinishedSequence(text)
}

const clearsScrollback = ({ lead, records, startsInAlternate }: Segment): boolean =>
  clearsNormalScreen([{ kind: 'output', data: lead }, ...records], startsInAlternate)

export class SessionPendingOutputBuffer {
  private older: Segment | null = null
  private newest = emptySegment()
  private clearSeq = 0
  overflowed = false
  seq = 0

  /** Both must already include every recorded entry. */
  constructor(
    private readonly readScreen: () => TerminalSnapshot | null,
    private readonly isAlternateScreen: () => boolean | undefined
  ) {}

  /** Everything since the last take; empty once some of it was dropped. */
  get records(): PendingOutputRecord[] {
    return this.overflowed ? [] : [...(this.older?.records ?? []), ...this.newest.records]
  }

  hydrate(state: {
    pendingOutputRecords: readonly PendingOutputRecord[]
    pendingOutputSeq: number
    pendingOutputOverflowed: boolean
    pendingOutputClearSeq?: number
    checkpoint: { partialEscapeTailAnsi: string }
  }): void {
    this.clear()
    this.newest.records = state.pendingOutputRecords.slice()
    // An older daemon's clear may have run before a switch that an earlier take cut in two.
    const isLegacySender = state.pendingOutputClearSeq === undefined
    if (switchesScreen(this.newest.records) || (isLegacySender && this.newest.records.length > 0)) {
      this.newest.startsInAlternate = undefined
    }
    if (!this.newest.records.some(({ kind }) => kind === 'output')) {
      // A clear can be split over the handover.
      this.newest.lead = unfinishedSequence(state.checkpoint.partialEscapeTailAnsi)
    }
    for (const r of this.newest.records) {
      this.newest.bytes += r.kind === 'output' ? r.data.length : 8
    }
    this.seq = state.pendingOutputSeq
    this.overflowed = state.pendingOutputOverflowed
    // An older daemon does not say whether the output it dropped held a clear.
    this.clearSeq = state.pendingOutputClearSeq ?? (this.overflowed ? this.seq + 1 : 0)
    // The sender knew the screen: a clear it did not count ran in a full-screen program.
    if (
      this.newest.records.length > 0 &&
      this.newest.startsInAlternate === undefined &&
      state.pendingOutputClearSeq !== undefined &&
      this.clearSeq <= this.seq
    ) {
      this.newest.startsInAlternate = clearsScrollback(this.newest) || undefined
    }
  }

  /** Counts output not taken yet as the next take. */
  get lastClearSeq(): number {
    return this.olderClears() || clearsScrollback(this.newest) ? this.seq + 1 : this.clearSeq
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
    if (this.olderClears()) {
      this.clearSeq = this.seq + 1
    }
    this.older = this.newest
    this.newest = emptySegment(this.readBase(), leadAfter(this.older), this.isAlternateScreen())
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
      return {
        records: [],
        seq: this.seq,
        overflowed: true,
        snapshot: null,
        lastClearSeq: this.lastClearSeq
      }
    }
    const snapshot = includeSnapshot
      ? takeSnapshot(() => jsonBytes([this.records, releasedHeldBytes]))
      : null
    const { records, overflowed, lastClearSeq } = this
    const overflowTail = overflowed && wantsOverflowTail ? this.keptTail() : undefined
    this.clear()
    this.clearSeq = lastClearSeq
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
      lastClearSeq,
      snapshot
    }
    const withTail = { ...taken, overflowTail }
    // An oversized reply is refused whole, and with it the snapshot.
    return overflowTail && jsonBytes(withTail) <= REPLY_MAX_BYTES ? withTail : taken
  }

  clear(): void {
    this.older = null
    this.newest = emptySegment(null, leadAfter(this.newest), this.isAlternateScreen())
    this.overflowed = false
  }

  private olderClears(): boolean {
    return this.older !== null && clearsScrollback(this.older)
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
