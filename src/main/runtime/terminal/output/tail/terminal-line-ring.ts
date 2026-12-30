import { trimTerminalLineRight } from './terminal-tail-line-controls'
import { MAX_TAIL_LINES } from './terminal-tail-limits'
import {
  handleAliasedTerminalLineRingWrite,
  type TerminalLineRingOwner
} from './terminal-ring-ownership'
import { TerminalRingSentinelIndex } from './terminal-ring-sentinel-index'

export type { TerminalLineRingOwner }

// Smallest power of 2 >= MAX_TAIL_LINES (2000), so ring indexing uses bitwise AND.
const MAX_RING_CAPACITY = 1 << Math.ceil(Math.log2(Math.max(16, MAX_TAIL_LINES)))
const INITIAL_RING_CAPACITY = 16
const EMPTY_STRING_ARRAY: string[] = []

export type LineTest = (line: string) => boolean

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
  private _revision = 0
  private readonly sentinels: TerminalRingSentinelIndex | null
  private cachedArray: string[] | null = null
  private lineScan: {
    tests: readonly LineTest[]
    found: { scannedTo: number; last: number }[]
  } | null = null
  private clippedSeqs: Set<number> | null = null
  private owner: TerminalLineRingOwner | null = null
  readonly isReadonlyEmpty: boolean

  constructor(
    options: {
      trackSentinels?: boolean
      readonlyEmpty?: boolean
      owner?: TerminalLineRingOwner
    } = {}
  ) {
    this.sentinels = options.trackSentinels ? new TerminalRingSentinelIndex() : null
    this.isReadonlyEmpty = Boolean(options.readonlyEmpty)
    this.owner = options.owner ?? null
  }

  /** Ensure exclusive ownership before mutation: throw in test/e2e/dev; clone and warn in production. */
  ensureWritableForOwner(owner: TerminalLineRingOwner): TerminalLineRing {
    if (this.isReadonlyEmpty || this.owner === owner) {
      return this
    }
    if (this.owner !== null) {
      handleAliasedTerminalLineRingWrite()
      return this.clone(owner)
    }
    this.owner = owner
    return this
  }

  isOwnedBy(owner: TerminalLineRingOwner): boolean {
    return this.isReadonlyEmpty || this.owner === null || this.owner === owner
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
  /** Changes whenever the retained lines may have. */
  get revision(): number {
    return this._revision
  }

  at(index: number): string {
    return this.slots[(this.head + index) & this.mask]!
  }

  slice(start: number = 0, end: number = this._length): string[] {
    const from = start < 0 ? Math.max(this._length + start, 0) : Math.min(start, this._length)
    const to = end < 0 ? Math.max(this._length + end, 0) : Math.min(end, this._length)
    const result: string[] = []
    for (let i = from; i < to; i += 1) {
      result.push(this.at(i))
    }
    return result
  }

  sliceTail(count: number): string[] {
    return count <= 0 || this._length === 0 ? [] : this.slice(Math.max(0, this._length - count))
  }

  toArray(): string[] {
    return this._length === 0 ? EMPTY_STRING_ARRAY : (this.cachedArray ??= this.slice(0))
  }

  hasClippedInRange(startIndex: number, endIndex: number): boolean {
    if (this.clippedSeqs === null || this.clippedSeqs.size === 0 || endIndex <= startIndex) {
      return false
    }
    const fromSeq = this._baseSeq + Math.max(0, startIndex)
    const toSeq = this._baseSeq + Math.min(this._length, endIndex)
    for (const seq of this.clippedSeqs) {
      if (seq >= fromSeq && seq < toSeq) {
        return true
      }
    }
    return false
  }

  getClippedOffsets(startIndex: number, endIndex: number): number[] {
    if (this.clippedSeqs === null || this.clippedSeqs.size === 0 || endIndex <= startIndex) {
      return []
    }
    const clampedStart = Math.max(0, startIndex)
    const fromSeq = this._baseSeq + clampedStart
    const toSeq = this._baseSeq + Math.min(this._length, endIndex)
    const offsets: number[] = []
    for (const seq of this.clippedSeqs) {
      if (seq >= fromSeq && seq < toSeq) {
        offsets.push(seq - fromSeq)
      }
    }
    return offsets.sort((a, b) => a - b)
  }

  equals(other: TerminalLineRing): boolean {
    if (this === other) {
      return true
    }
    if (this._length !== other._length || this._totalChars !== other._totalChars) {
      return false
    }
    const thisClippedSize = this.clippedSeqs?.size ?? 0
    const otherClippedSize = other.clippedSeqs?.size ?? 0
    if (thisClippedSize !== otherClippedSize) {
      return false
    }
    if (thisClippedSize > 0) {
      const seqDelta = other._baseSeq - this._baseSeq
      for (const seq of this.clippedSeqs!) {
        if (!other.clippedSeqs!.has(seq + seqDelta)) {
          return false
        }
      }
    }
    for (let i = 0; i < this._length; i += 1) {
      if (this.at(i) !== other.at(i)) {
        return false
      }
    }
    return true
  }

  clone(owner?: TerminalLineRingOwner): TerminalLineRing {
    const copy = new TerminalLineRing({ trackSentinels: this.sentinels !== null, owner })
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
    if (this.clippedSeqs !== null && this.clippedSeqs.size > 0) {
      copy.clippedSeqs = new Set(this.clippedSeqs)
    }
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
    appendedRightTrimmed: boolean = true,
    clippedOffsets?: readonly number[]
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
      this.contentChanged()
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
      const startSeq = this._baseSeq + this._length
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
      if (clippedOffsets && clippedOffsets.length > 0) {
        for (let i = 0; i < clippedOffsets.length; i += 1) {
          const offset = clippedOffsets[i]!
          if (offset >= appendedStart && offset < appended.length) {
            ;(this.clippedSeqs ??= new Set()).add(startSeq + (offset - appendedStart))
          }
        }
      }
      if (!appendedRightTrimmed) {
        this._rightTrimmed = false
      }
    }

    this.contentChanged()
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
      const truncateSeq = this._baseSeq + clampedPrefix
      for (let i = clampedPrefix; i < this._length; i += 1) {
        const slotIdx = (this.head + i) & this.mask
        this._totalChars -= this.slots[slotIdx]!.length
        this.slots[slotIdx] = undefined
      }
      this._length = clampedPrefix
      if (this.clippedSeqs !== null) {
        for (const seq of this.clippedSeqs) {
          if (seq >= truncateSeq) {
            this.clippedSeqs.delete(seq)
          }
        }
        if (this.clippedSeqs.size === 0) {
          this.clippedSeqs = null
        }
      }
      this.sentinels?.truncateFrom(truncateSeq)
      this.rescanLinesFrom(truncateSeq)
    }
    if (!this._rightTrimmed && this._length > 0) {
      this.rightTrimRetainedRows()
    }
    const truncated = this.append(replacement, maxLines, maxChars, charCapPartialChars, true)
    this.contentChanged()
    return truncated
  }

  /** Replace all retained lines with `lines` and apply caps. */
  replaceAll(
    lines: readonly string[],
    maxLines: number,
    maxChars: number,
    charCapPartialChars: number | null,
    rightTrimmed: boolean = true,
    clippedOffsets?: readonly number[]
  ): boolean {
    this.assertMutable()
    this.resetSlots(this._length, true)
    return this.append(lines, maxLines, maxChars, charCapPartialChars, rightTrimmed, clippedOffsets)
  }

  hasSentinelMatch(): boolean {
    return this.sentinels?.hasMatch(this._length, this._baseSeq, (i) => this.at(i)) ?? false
  }
  getSentinelMatchIndices(): number[] {
    return this.sentinels?.matchIndices(this._length, this._baseSeq, (i) => this.at(i)) ?? []
  }

  /** Per test, the sequence of the last retained line it matches, else -1. Tests read the trimmed,
   *  lowercased line; repeat calls with one list read only new or rewritten lines. */
  lastMatches(tests: readonly LineTest[]): number[] {
    if (this.lineScan?.tests !== tests) {
      this.lineScan = { tests, found: tests.map(() => ({ scannedTo: 0, last: -1 })) }
    }
    const end = this._baseSeq + this._length
    const lines = new Map<number, string>()
    const lineAt = (seq: number): string => {
      const line =
        lines.get(seq) ??
        this.at(seq - this._baseSeq)
          .trim()
          .toLowerCase()
      lines.set(seq, line)
      return line
    }
    return this.lineScan.found.map((entry, index) => {
      const start = Math.max(entry.scannedTo, this._baseSeq)
      let seq = end - 1
      while (seq >= start && !tests[index]!(lineAt(seq))) {
        seq -= 1
      }
      entry.last = seq >= start ? seq : entry.last
      entry.scannedTo = end
      return entry.last >= this._baseSeq ? entry.last : -1
    })
  }

  private rescanLinesFrom(seq: number): void {
    for (const entry of this.lineScan?.found ?? []) {
      if (entry.last >= seq) {
        entry.last = -1
        entry.scannedTo = 0
      }
      entry.scannedTo = Math.min(entry.scannedTo, seq)
    }
  }

  private contentChanged(): void {
    this.cachedArray = null
    this._revision += 1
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
        totalChars -= (
          dropCount < existingLen ? this.at(dropCount) : appended[dropCount - existingLen]!
        ).length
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
    if (this.clippedSeqs !== null) {
      this.clippedSeqs.delete(this._baseSeq)
      if (this.clippedSeqs.size === 0) {
        this.clippedSeqs = null
      }
    }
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
    this.clippedSeqs = null
    this.contentChanged()
    this.sentinels?.reset()
  }

  private ensureCapacity(required: number): void {
    if (required <= this.slots.length) {
      return
    }
    let next = Math.max(INITIAL_RING_CAPACITY, this.slots.length)
    while (next < required) {
      next *= 2
    }
    const capped = required <= MAX_RING_CAPACITY ? Math.min(next, MAX_RING_CAPACITY) : next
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
export const EMPTY_TRANSCRIPT_LINE_RING = new TerminalLineRing({ readonlyEmpty: true })
export const createTerminalLineRing = (
  options?: ConstructorParameters<typeof TerminalLineRing>[0]
): TerminalLineRing => new TerminalLineRing(options)
