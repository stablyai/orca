/** Output held while a chat reopens stays under this; past it the oldest half is let go. */
const HELD_MAX_CHARS = 64 * 1024 * 1024
/** Bounds retained entry objects when lines are tiny or blank. */
const HELD_MAX_ENTRIES = 131_072

/** `seq` null is a held request (with `pendingSeq`) or continuation retirement (with `retirementSeq`); `line` '' only advances the cursor. */
export type HeldOutputLine = {
  seq: number | null
  line: string
  pendingSeq?: number
  retirementSeq?: number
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
  maxEntries = HELD_MAX_ENTRIES,
  onDrop?: (line: string) => void
): { held: HeldOutputLine[]; chars: number; through: number } | null {
  let leftEntries = 0
  for (let i = 0; i < held.length; i++) {
    if (held[i]!.seq !== null) {
      leftEntries += 1
    }
  }
  if (chars <= max && leftEntries <= maxEntries) {
    return null
  }
  const kept: HeldOutputLine[] = []
  let through: number | null = null
  let left = chars
  let at = 0
  for (; at < held.length && (left > max / 2 || leftEntries > maxEntries / 2); at++) {
    const entry = held[at]!
    if (entry.seq === null) {
      kept.push(entry)
      continue
    }
    if (entry.line.length > 0) {
      onDrop?.(entry.line)
    }
    left -= entry.line.length
    leftEntries -= 1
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
  /** Requests still in the queue (not yet handed on by `next()`): a reconnect that drops them must ask again. */
  private readonly pending = new Set<number>()

  constructor(
    private readonly maxChars = HELD_MAX_CHARS,
    private readonly maxEntries = HELD_MAX_ENTRIES
  ) {}

  get retainedChars(): number {
    return this.chars
  }

  get retainedEntries(): number {
    return this.lines.length - this.releasedTo
  }

  /** Consumed slots before `releasedTo` that still hold a payload reference (should stay 0). */
  get retainedConsumedSlots(): number {
    let count = 0
    for (let i = 0; i < this.releasedTo; i += 1) {
      if (this.lines[i] !== undefined) {
        count += 1
      }
    }
    return count
  }

  holdRequest(pendingSeq: number, line: string): void {
    this.pending.add(pendingSeq)
    this.lines.push({ seq: null, line, pendingSeq })
  }

  /** Queues continuation retirement lines ahead of held data so they survive later cuts and respect backpressure. */
  holdRetirements(through: number, lines: readonly string[]): void {
    if (lines.length === 0) {
      return
    }
    let insertAt = this.releasedTo
    while (insertAt < this.lines.length && this.lines[insertAt]?.seq === null) {
      insertAt += 1
    }
    const entries: HeldOutputLine[] = lines.map((line) => ({
      seq: null,
      line,
      retirementSeq: through
    }))
    this.lines.splice(insertAt, 0, ...entries)
  }

  /** A line, or (`line` '') only the cursor; past the cap the oldest goes, returning the cut seq and dropped lines. */
  hold(
    seq: number | null,
    line: string,
    mayCut: boolean
  ): { through: number; dropped: string[] } | null {
    // Consecutive cursor-only entries collapse onto one so blank lines never grow the queue.
    if (seq !== null && line.length === 0 && this.lines.length > this.releasedTo) {
      const tail = this.lines.at(-1)!
      if (tail.seq !== null && tail.line.length === 0) {
        if (seq > tail.seq) {
          tail.seq = seq
        }
        return null
      }
    }
    this.lines.push({ seq, line })
    if (seq !== null) {
      this.chars += line.length
      this.dataEntries += 1
    }
    if (!mayCut || (this.chars <= this.maxChars && this.dataEntries <= this.maxEntries)) {
      return null
    }
    const unreleased: HeldOutputLine[] = []
    for (let i = this.releasedTo; i < this.lines.length; i += 1) {
      const entry = this.lines[i]
      if (entry) {
        unreleased.push(entry)
      }
    }
    const dropped: string[] = []
    const cut = cutHeldOutput(unreleased, this.chars, this.maxChars, this.maxEntries, (item) => {
      dropped.push(item)
    })
    if (cut) {
      this.lines = cut.held
      this.releasedTo = 0
      this.chars = cut.chars
      this.dataEntries = cut.held.reduce((count, entry) => count + (entry.seq !== null ? 1 : 0), 0)
      return { through: cut.through, dropped }
    }
    return null
  }

  next(): HeldOutputLine | undefined {
    if (this.releasedTo >= this.lines.length) {
      return undefined
    }
    const index = this.releasedTo
    const entry = this.lines[index]!
    this.lines[index] = undefined
    this.releasedTo = index + 1
    if (entry.pendingSeq !== undefined) {
      this.pending.delete(entry.pendingSeq)
    }
    if (entry.seq !== null) {
      this.chars -= entry.line.length
      this.dataEntries -= 1
    }
    if (this.releasedTo > 1_024 && this.releasedTo * 2 > this.lines.length) {
      this.lines.splice(0, this.releasedTo)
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
      const { seq } = this.lines[at]!
      if (seq !== null && seq > released) {
        return seq
      }
    }
    return null
  }
}
