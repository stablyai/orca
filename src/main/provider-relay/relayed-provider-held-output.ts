/** Output held while a chat reopens stays under this; past it the oldest half is let go. */
export const HELD_MAX_CHARS = 64 * 1024 * 1024
/** Entry cap alongside `HELD_MAX_CHARS` so tiny lines cannot grow the held queue unboundedly. */
export const HELD_MAX_ENTRIES = 131_072
const COMPACT_AFTER = 1_024

/** `seq` null is a held request; `line` '' only advances the cursor. */
export type HeldOutputLine = {
  seq: number | null
  line: string
  pendingSeq?: number
  /** Earliest spool seq represented when adjacent empty cursor entries coalesce. */
  firstSeq?: number
}

/**
 * A reopen that never finishes can't grow main's memory for good: past the cap the oldest held
 * output goes (one cursor entry still passes it, so it's acked), and what follows continues its
 * items on new rows. Held requests stay, as they must still be answered. Null under the cap.
 */
export function cutHeldOutput(
  held: readonly HeldOutputLine[],
  chars: number,
  max = HELD_MAX_CHARS,
  maxEntries = HELD_MAX_ENTRIES
): { held: HeldOutputLine[]; chars: number; through: number } | null {
  if (chars <= max && held.length <= maxEntries) {
    return null
  }
  const kept: HeldOutputLine[] = []
  let through: number | null = null
  let left = chars
  let at = 0
  for (
    ;
    at < held.length && (left > max / 2 || kept.length + 1 + (held.length - at) > maxEntries / 2);
    at++
  ) {
    const entry = held[at]!
    if (entry.seq === null) {
      kept.push(entry)
      continue
    }
    left -= entry.line.length
    through = entry.seq
  }
  return through === null
    ? null
    : { held: [...kept, { seq: through, line: '' }, ...held.slice(at)], chars: left, through }
}

/** Output held until the chat is ready, handed on in order by `next()`. */
export class RelayedProviderHeldOutput {
  private lines: (HeldOutputLine | undefined)[] = []
  private releasedTo = 0
  private chars = 0
  private dataEntries = 0
  /** Requests held, not yet handed on: a reconnect that drops them must have them asked again. */
  private readonly pending = new Set<number>()

  constructor(
    private readonly maxChars = HELD_MAX_CHARS,
    private readonly maxEntries = HELD_MAX_ENTRIES
  ) {}

  get retainedEntries(): number {
    return this.lines.length - this.releasedTo
  }

  get retainedChars(): number {
    return this.chars
  }

  /** Whether appending a spool line of `lineLength` stays within both held caps. */
  canHold(lineLength: number): boolean {
    // Always accept at least one spool data entry so an oversized record makes progress past held pending requests.
    if (this.dataEntries === 0) {
      return true
    }
    if (lineLength === 0 && this.releasedTo < this.lines.length) {
      const last = this.lines.at(-1)
      if (last && last.seq !== null && last.line.length === 0) {
        return true
      }
    }
    return this.chars + lineLength <= this.maxChars && this.retainedEntries < this.maxEntries
  }

  /** First unconsumed spool data seq currently held, or null if none. */
  firstDataSeq(): number | null {
    for (let at = this.releasedTo; at < this.lines.length; at++) {
      const entry = this.lines[at]
      if (entry && entry.seq !== null) {
        return entry.firstSeq ?? entry.seq
      }
    }
    return null
  }

  /** Drops unconsumed spool data entries while preserving held `relayPending` requests. */
  discardData(): void {
    const kept: HeldOutputLine[] = []
    for (let at = this.releasedTo; at < this.lines.length; at++) {
      const entry = this.lines[at]
      if (entry && entry.seq === null) {
        kept.push(entry)
      }
    }
    this.lines = kept
    this.releasedTo = 0
    this.chars = 0
    this.dataEntries = 0
  }

  holdRequest(pendingSeq: number, line: string): void {
    if (this.pending.has(pendingSeq)) {
      return
    }
    this.pending.add(pendingSeq)
    this.lines.push({ seq: null, line, pendingSeq })
  }

  /** A line, or (`line` '') only the cursor; past the cap the oldest goes, through the seq returned. */
  hold(seq: number | null, line: string, mayCut: boolean): number | null {
    // Collapse adjacent cursor-only entries so blank/passed lines stay O(1).
    if (seq !== null && line.length === 0 && this.releasedTo < this.lines.length) {
      const last = this.lines.at(-1)
      if (last && last.seq !== null && last.line.length === 0) {
        last.firstSeq = Math.min(last.firstSeq ?? last.seq, seq)
        last.seq = Math.max(last.seq, seq)
        return null
      }
    }
    this.lines.push({ seq, line })
    if (seq !== null) {
      this.chars += line.length
      this.dataEntries += 1
    }
    if (!mayCut || (this.chars <= this.maxChars && this.retainedEntries <= this.maxEntries)) {
      return null
    }
    if (this.releasedTo > 0) {
      this.lines = this.lines.slice(this.releasedTo)
      this.releasedTo = 0
    }
    const cut = cutHeldOutput(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: releasedTo is 0 so every slot is defined
      this.lines as HeldOutputLine[],
      this.chars,
      this.maxChars,
      this.maxEntries
    )
    if (cut) {
      this.lines = cut.held
      this.chars = cut.chars
      this.dataEntries = 0
      for (const entry of cut.held) {
        if (entry.seq !== null) {
          this.dataEntries += 1
        }
      }
    }
    return cut?.through ?? null
  }

  next(): HeldOutputLine | undefined {
    if (this.releasedTo >= this.lines.length) {
      return undefined
    }
    const entry = this.lines[this.releasedTo]
    // Clear consumed slot immediately so slow drains never retain delivered payload strings.
    this.lines[this.releasedTo] = undefined
    this.releasedTo += 1
    if (entry) {
      if (entry.seq !== null) {
        this.chars -= entry.line.length
        this.dataEntries -= 1
      }
      if (entry.pendingSeq !== undefined) {
        this.pending.delete(entry.pendingSeq)
      }
    }
    if (this.releasedTo > COMPACT_AFTER && this.releasedTo * 2 >= this.lines.length) {
      this.lines = this.lines.slice(this.releasedTo)
      this.releasedTo = 0
    }
    return entry
  }

  get more(): boolean {
    return this.releasedTo < this.lines.length
  }

  /** Drops everything held; returns the requests never handed on, to be asked again. */
  reset(): number[] {
    const requests = [...this.pending]
    this.lines = []
    this.releasedTo = 0
    this.chars = 0
    this.dataEntries = 0
    this.pending.clear()
    return requests
  }

  /** The first spool line still held past `released`, not yet handed on. */
  firstAfter(released: number): number | null {
    for (let at = this.releasedTo; at < this.lines.length; at++) {
      const entry = this.lines[at]
      if (entry && entry.seq !== null && entry.seq > released) {
        return entry.seq
      }
    }
    return null
  }
}
