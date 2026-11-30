import { trimTerminalLineRight } from './terminal-tail-line-controls'
import { MAX_TAIL_LINES } from './terminal-tail-limits'
import { TerminalRingSentinelIndex } from './terminal-ring-sentinel-index'

// Smallest power of 2 >= MAX_TAIL_LINES (2000), so ring indexing uses bitwise AND.
const MAX_RING_CAPACITY = 1 << Math.ceil(Math.log2(Math.max(16, MAX_TAIL_LINES)))
const INITIAL_RING_CAPACITY = 16
const EMPTY_STRING_ARRAY: string[] = []

/**
 * Bounded circular buffer of retained terminal lines.
 * Appending k lines is O(k + evicted) with no 2,000-element copy per chunk.
 */
export class TerminalLineRing {
  private slots: (string | undefined)[] = []
  private mask = 0
  private head = 0
  private _length = 0
  private _totalChars = 0
  private _rightTrimmed = true
  private _baseSeq = 0
  private readonly sentinels: TerminalRingSentinelIndex | null
  private cachedArray: string[] | null = null
  readonly isReadonlyEmpty: boolean

  constructor(options: { trackSentinels?: boolean; readonlyEmpty?: boolean } = {}) {
    this.sentinels = options.trackSentinels === true ? new TerminalRingSentinelIndex() : null
    this.isReadonlyEmpty = options.readonlyEmpty === true
  }

  get length(): number {
    return this._length
  }
  get totalChars(): number {
    return this._totalChars
  }
  get rightTrimmed(): boolean {
    return this._rightTrimmed
  }

  at(index: number): string {
    return this.slots[(this.head + index) & this.mask]!
  }

  slice(start: number = 0, end: number = this._length): string[] {
    const len = this._length
    const from = start < 0 ? Math.max(len + start, 0) : Math.min(start, len)
    const to = end < 0 ? Math.max(len + end, 0) : Math.min(end, len)
    const result: string[] = []
    for (let i = from; i < to; i += 1) {
      result.push(this.slots[(this.head + i) & this.mask]!)
    }
    return result
  }

  sliceTail(count: number): string[] {
    return count <= 0 || this._length === 0
      ? []
      : this.slice(Math.max(0, this._length - count), this._length)
  }

  toArray(): string[] {
    return this._length === 0 ? EMPTY_STRING_ARRAY : (this.cachedArray ??= this.slice(0))
  }

  equals(other: TerminalLineRing): boolean {
    if (this === other) {
      return true
    }
    if (this._length !== other._length || this._totalChars !== other._totalChars) {
      return false
    }
    for (let i = 0; i < this._length; i += 1) {
      if (this.at(i) !== other.at(i)) {
        return false
      }
    }
    return true
  }

  clone(): TerminalLineRing {
    const copy = new TerminalLineRing({ trackSentinels: this.sentinels !== null })
    if (this._length === 0) {
      return copy
    }
    copy.ensureCapacity(this._length)
    for (let i = 0; i < this._length; i += 1) {
      copy.slots[i] = this.at(i)
    }
    copy._length = this._length
    copy._totalChars = this._totalChars
    copy._rightTrimmed = this._rightTrimmed
    copy._baseSeq = this._baseSeq
    if (this.sentinels !== null) {
      Object.assign(copy.sentinels!, this.sentinels.clone())
    }
    return copy
  }

  /** Append right-trimmed lines and enforce line/char retention caps from the front. */
  append(
    appended: readonly string[],
    maxLines: number,
    maxChars: number,
    charCapPartialChars: number | null,
    appendedRightTrimmed: boolean = true
  ): boolean {
    this.assertMutable()
    const existingLen = this._length
    if (appended.length === 0) {
      const charBudget =
        charCapPartialChars === null ? Number.POSITIVE_INFINITY : maxChars - charCapPartialChars
      if (this._length <= maxLines && this._totalChars <= charBudget) {
        return false
      }
      while (this._length > maxLines || (this._length > 0 && this._totalChars > charBudget)) {
        this.shiftOne()
      }
      this.sentinels?.pruneBefore(this._baseSeq)
      this.cachedArray = null
      return true
    }

    const dropCount = this.resolveDropCount(appended, maxLines, maxChars, charCapPartialChars)
    const droppedFromExisting = Math.min(dropCount, existingLen)
    const appendedStart = dropCount - droppedFromExisting
    const finalLength = existingLen - droppedFromExisting + (appended.length - appendedStart)

    if (droppedFromExisting === existingLen) {
      this.resetSlots(existingLen + appendedStart, appendedRightTrimmed)
    } else if (droppedFromExisting > 0) {
      for (let i = 0; i < droppedFromExisting; i += 1) {
        this.shiftOne()
      }
      this.sentinels?.pruneBefore(this._baseSeq)
    }

    if (appendedStart < appended.length) {
      this.ensureCapacity(finalLength)
      const sentinel = this.sentinels?.beginAppend(this._length === 0) ?? null
      for (let i = appendedStart; i < appended.length; i += 1) {
        const line = appended[i]!
        const seq = this._baseSeq + this._length
        this.slots[(this.head + this._length) & this.mask] = line
        this._length += 1
        this._totalChars += line.length
        if (sentinel !== null && sentinel.test(line)) {
          this.sentinels!.recordMatch(seq)
        }
      }
      if (!appendedRightTrimmed) {
        this._rightTrimmed = false
      }
    }

    this.cachedArray = null
    return dropCount > 0
  }

  /** Replace the tail suffix [prefixLength, length) with `replacement` and apply caps. */
  replaceSuffix(
    prefixLength: number,
    replacement: readonly string[],
    maxLines: number,
    maxChars: number,
    charCapPartialChars: number | null
  ): boolean {
    this.assertMutable()
    const clampedPrefix = Math.max(0, Math.min(prefixLength, this._length))
    if (clampedPrefix < this._length) {
      for (let i = clampedPrefix; i < this._length; i += 1) {
        const slotIdx = (this.head + i) & this.mask
        this._totalChars -= this.slots[slotIdx]!.length
        this.slots[slotIdx] = undefined
      }
      this._length = clampedPrefix
      this.sentinels?.truncateFrom(this._baseSeq + clampedPrefix)
    }
    if (!this._rightTrimmed && this._length > 0) {
      this.rightTrimRetainedRows()
    }
    const truncated = this.append(replacement, maxLines, maxChars, charCapPartialChars, true)
    this.cachedArray = null
    return truncated
  }

  /** Replace all retained lines with `lines` and apply caps. */
  replaceAll(
    lines: readonly string[],
    maxLines: number,
    maxChars: number,
    charCapPartialChars: number | null,
    rightTrimmed: boolean = true
  ): boolean {
    this.assertMutable()
    this.resetSlots(this._length, true)
    const truncated = this.append(lines, maxLines, maxChars, charCapPartialChars, rightTrimmed)
    this.cachedArray = null
    return truncated
  }

  hasSentinelMatch(): boolean {
    return this.sentinels?.hasMatch(this._length, this._baseSeq, (i) => this.at(i)) ?? false
  }

  getSentinelMatchIndices(): number[] {
    return this.sentinels?.matchIndices(this._length, this._baseSeq, (i) => this.at(i)) ?? []
  }

  static fromLines(
    lines: readonly string[],
    options: { trackSentinels?: boolean; rightTrimmed?: boolean } = {}
  ): TerminalLineRing {
    const ring = new TerminalLineRing({ trackSentinels: options.trackSentinels })
    if (lines.length === 0) {
      return ring
    }
    const rightTrimmed =
      options.rightTrimmed ??
      lines.every(
        (line) =>
          line.charCodeAt(line.length - 1) !== 0x20 && line.charCodeAt(line.length - 1) !== 0x09
      )
    ring.append(
      lines,
      Math.max(MAX_TAIL_LINES, lines.length),
      Number.MAX_SAFE_INTEGER,
      null,
      rightTrimmed
    )
    return ring
  }

  private assertMutable(): void {
    if (this.isReadonlyEmpty) {
      throw new Error('Cannot mutate shared empty TerminalLineRing')
    }
  }

  private resolveDropCount(
    appended: readonly string[],
    maxLines: number,
    maxChars: number,
    charCapPartialChars: number | null
  ): number {
    const existingLen = this._length
    let totalChars = this._totalChars
    for (let i = 0; i < appended.length; i += 1) {
      totalChars += appended[i]!.length
    }
    const combinedLength = existingLen + appended.length
    let dropCount = Math.max(0, combinedLength - maxLines)
    for (let i = 0; i < dropCount; i += 1) {
      totalChars -= (i < existingLen ? this.at(i) : appended[i - existingLen]!).length
    }
    if (charCapPartialChars !== null) {
      const charBudget = maxChars - charCapPartialChars
      while (dropCount < combinedLength && totalChars > charBudget) {
        const line =
          dropCount < existingLen ? this.at(dropCount) : appended[dropCount - existingLen]!
        totalChars -= line.length
        dropCount += 1
      }
    }
    return dropCount
  }

  private rightTrimRetainedRows(): void {
    let trimmedAny = false
    for (let i = 0; i < this._length; i += 1) {
      const slotIdx = (this.head + i) & this.mask
      const line = this.slots[slotIdx]!
      const trimmed = trimTerminalLineRight(line)
      if (trimmed !== line) {
        this._totalChars -= line.length - trimmed.length
        this.slots[slotIdx] = trimmed
        trimmedAny = true
      }
    }
    this._rightTrimmed = true
    if (trimmedAny) {
      this.sentinels?.invalidate()
    }
  }

  private shiftOne(): void {
    this._totalChars -= this.slots[this.head]!.length
    this.slots[this.head] = undefined
    this.head = (this.head + 1) & this.mask
    this._length -= 1
    this._baseSeq += 1
  }

  private resetSlots(seqAdvance: number, rightTrimmed: boolean): void {
    for (let i = 0; i < this._length; i += 1) {
      this.slots[(this.head + i) & this.mask] = undefined
    }
    this._baseSeq += seqAdvance
    this.head = 0
    this._length = 0
    this._totalChars = 0
    this._rightTrimmed = rightTrimmed
    this.sentinels?.reset()
  }

  private ensureCapacity(required: number): void {
    if (required <= this.slots.length) {
      return
    }
    let nextCapacity = Math.max(INITIAL_RING_CAPACITY, this.slots.length)
    while (nextCapacity < required) {
      nextCapacity *= 2
    }
    const capped =
      required <= MAX_RING_CAPACITY ? Math.min(nextCapacity, MAX_RING_CAPACITY) : nextCapacity
    const nextSlots = Array.from<string | undefined>({ length: capped })
    for (let i = 0; i < this._length; i += 1) {
      nextSlots[i] = this.at(i)
    }
    this.slots = nextSlots
    this.mask = capped - 1
    this.head = 0
  }
}

export const EMPTY_TAIL_LINE_RING = new TerminalLineRing({
  trackSentinels: true,
  readonlyEmpty: true
})
export const EMPTY_TRANSCRIPT_LINE_RING = new TerminalLineRing({
  trackSentinels: false,
  readonlyEmpty: true
})
export const createTerminalLineRing = (options?: { trackSentinels?: boolean }): TerminalLineRing =>
  new TerminalLineRing(options)
