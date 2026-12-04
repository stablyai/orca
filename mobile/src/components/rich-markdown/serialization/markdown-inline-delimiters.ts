import {
  canBareUrlCloseDelimiter,
  DELIM_STRIDE,
  findMatchingOpener,
  PAIR_STRIDE
} from './markdown-emphasis-boundaries'
import {
  compactDelimiterSuffix,
  materializeDelimiterParts,
  MAX_EMPHASIS_DEPTH
} from './markdown-emphasis-emit'
import type { SearchCursor } from './markdown-inline-scanners'

export { UNDERSCORE_DELIMITER_ATTRIBUTE } from './markdown-emphasis-emit'

// Local numeric constants avoid CJS namespace getter overhead inside the hot delimiter loop.
const D_CHAR = 0
const D_COUNT = 5
const D_FLAGS = 6
const D_PREV = 9
const D_NEXT = 10
const D_OPEN1 = 11
const D_OPEN2 = 12
const D_CLOSE1 = 13
const D_CLOSE2 = 14
const FLAG_CAN_OPEN = 1
const FLAG_CAN_CLOSE = 2
const FLAG_OPEN_STRONG = 4
const FLAG_OPEN_EM = 8
const FLAG_CLOSE_STRONG = 16
const FLAG_CLOSE_EM = 32
const FLAG_LINKED = 64

const CHAR_CODE = { '*': 0, _: 1, '~': 2 } as const
// Batch sequential flushes so 1.5 MiB formatted notes stay bounded (~1k delims / 2k parts).
const FLUSH_DELIM_THRESHOLD = 1024
const FLUSH_PARTS_THRESHOLD = 2048
const MAX_POOLED_STREAMS = 2
const MAX_RETAINED_SLOTS = 4096

// Compact online CommonMark Appendix A delimiter resolver over two flat numeric arrays (`d` and `p`).
export class InlineDelimiterStream {
  readonly parts: string[] = []
  private readonly d: number[] = []
  private readonly p: number[] = []
  private text = ''
  private allowLineBreaks = false
  private tail = -1
  private activeOpeners = 0
  private readonly liveCharOpen = [0, 0, 0]
  private hasUnderLeftover = false
  private oversized = false
  private openersBottom: number[] | null = null
  private hasAnyStar: boolean | null = null
  private compactedPartsEnd = 0
  private nextCompactParts = FLUSH_PARTS_THRESHOLD
  private nextCompactDelims = FLUSH_DELIM_THRESHOLD * DELIM_STRIDE
  private readonly starCursor: SearchCursor = { pos: -2 }

  private resetBatch(): void {
    if (this.d.length > MAX_RETAINED_SLOTS || this.parts.length > MAX_RETAINED_SLOTS) {
      this.oversized = true
    }
    this.parts.length = this.d.length = this.p.length = 0
    this.tail = -1
    this.activeOpeners = this.compactedPartsEnd = 0
    this.nextCompactParts = FLUSH_PARTS_THRESHOLD
    this.nextCompactDelims = FLUSH_DELIM_THRESHOLD * DELIM_STRIDE
    this.liveCharOpen.fill(0)
    this.hasUnderLeftover = false
    this.openersBottom = null
  }

  init(text: string, allowLineBreaks: boolean): this {
    this.text = text
    this.allowLineBreaks = allowLineBreaks
    this.oversized = false
    this.hasAnyStar = null
    this.starCursor.pos = -2
    this.resetBatch()
    return this
  }

  get hasLiveOpeners(): boolean {
    return this.activeOpeners > 0
  }

  get hasBuffered(): boolean {
    return this.parts.length > 0
  }

  pushPart(chunk: string): string {
    this.parts.push(chunk)
    return this.parts.length >= this.nextCompactParts ? this.flushOrCompact() : ''
  }

  private flushOrCompact(): string {
    if (this.activeOpeners === 0) {
      return this.flush(this.hasUnderLeftover)
    }
    if (this.activeOpeners < MAX_EMPHASIS_DEPTH && this.tail >= 0) {
      this.compactedPartsEnd = compactDelimiterSuffix(
        this.text,
        this.parts,
        this.d,
        this.p,
        this.tail,
        this.compactedPartsEnd,
        this.liveCharOpen[0]! > 0,
        this.liveCharOpen[0] === 0 && this.liveCharOpen[1] === 0 && !this.hasUnderLeftover,
        () => (this.hasAnyStar ??= this.text.includes('*')),
        this.starCursor,
        this.openersBottom,
        FLUSH_PARTS_THRESHOLD
      )
    }
    this.nextCompactParts = this.parts.length + FLUSH_PARTS_THRESHOLD
    this.nextCompactDelims = this.d.length + FLUSH_DELIM_THRESHOLD * DELIM_STRIDE
    return ''
  }

  private unlink(idx: number): void {
    const base = idx * DELIM_STRIDE
    const flags = this.d[base + D_FLAGS]!
    if ((flags & FLAG_LINKED) === 0) {
      return
    }
    this.d[base + D_FLAGS] = flags & ~FLAG_LINKED
    // Every FLAG_CAN_OPEN node incremented activeOpeners when pushed; FLAG_LINKED guarantees one decrement.
    if ((flags & FLAG_CAN_OPEN) !== 0) {
      this.activeOpeners--
      this.liveCharOpen[this.d[base + D_CHAR]!]!--
    }
    // Only open-side `_` leftovers care about future unmatched `_` closers on mid-stream flush.
    if (
      this.d[base + D_CHAR] === 1 &&
      this.d[base + D_COUNT]! > 0 &&
      this.d[base + D_OPEN1] !== -1
    ) {
      this.hasUnderLeftover = true
    }
    const prev = this.d[base + D_PREV]!
    const next = this.d[base + D_NEXT]!
    if (prev !== -1) {
      this.d[prev * DELIM_STRIDE + D_NEXT] = next
    }
    if (next !== -1) {
      this.d[next * DELIM_STRIDE + D_PREV] = prev
    } else {
      this.tail = prev
    }
  }

  private recordBottom(slot: number, value: number): void {
    this.openersBottom ??= Array.from({ length: 37 }, () => -1)
    this.openersBottom[slot] = value
  }

  // Reuses the live delimiter stack's exact matching rules for bare-URL boundary stops.
  canCloseBareUrl(
    char: '*' | '_' | '~',
    start: number,
    end: number,
    lineId: number,
    underscoreId: number
  ): boolean {
    const ch = CHAR_CODE[char]
    if (this.liveCharOpen[ch] === 0) {
      return false
    }
    const { matched, bottomSlot } = canBareUrlCloseDelimiter(
      this.text,
      this.allowLineBreaks,
      this.d,
      this.tail,
      this.openersBottom,
      ch,
      char,
      start,
      end,
      lineId,
      underscoreId
    )
    if (!matched && bottomSlot !== -1) {
      this.recordBottom(bottomSlot, this.tail)
    }
    return matched
  }

  pushDelimiter(
    char: '*' | '_' | '~',
    textStart: number,
    textEnd: number,
    canOpen: boolean,
    canClose: boolean,
    lineId: number,
    underscoreId: number
  ): string {
    const ch = CHAR_CODE[char]
    const len = textEnd - textStart
    const idx = this.d.length / DELIM_STRIDE
    const partIndex = this.parts.push('') - 1
    const prev = this.tail
    if (prev !== -1) {
      this.d[prev * DELIM_STRIDE + D_NEXT] = idx
    }
    this.tail = idx
    const flags = (canOpen ? FLAG_CAN_OPEN : 0) | (canClose ? FLAG_CAN_CLOSE : 0) | FLAG_LINKED
    this.d.push(
      ch,
      partIndex,
      textStart,
      textEnd,
      len,
      len,
      flags,
      lineId,
      underscoreId,
      prev,
      -1,
      -1,
      -1,
      -1,
      -1
    )
    if (canOpen) {
      this.activeOpeners++
      this.liveCharOpen[ch]!++
    }
    if (canClose) {
      this.resolveCloser(idx)
    }
    return this.d.length >= this.nextCompactDelims || this.parts.length >= this.nextCompactParts
      ? this.flushOrCompact()
      : ''
  }

  private isExhausted(base: number, ch: number): boolean {
    const f = this.d[base + D_FLAGS]!
    return (
      this.d[base + D_COUNT] === 0 ||
      ((f & FLAG_OPEN_STRONG) !== 0 && (ch === 2 || (f & FLAG_OPEN_EM) !== 0))
    )
  }

  private resolveCloser(closerIdx: number): void {
    const cb = closerIdx * DELIM_STRIDE
    const d = this.d
    const ch = d[cb + D_CHAR]!
    const closerCanOpen = (d[cb + D_FLAGS]! & FLAG_CAN_OPEN) !== 0

    while (d[cb + D_COUNT]! > 0) {
      const cFlags = d[cb + D_FLAGS]!
      const closeStrong = (cFlags & FLAG_CLOSE_STRONG) !== 0
      if (ch === 2 ? closeStrong : closeStrong && (cFlags & FLAG_CLOSE_EM) !== 0) {
        break
      }
      const { found, use, bottomSlot } = findMatchingOpener(d, closerIdx, this.openersBottom)
      if (found === -1) {
        this.recordBottom(bottomSlot, closerIdx - 1)
        break
      }

      const ob = found * DELIM_STRIDE
      d[ob + D_COUNT]! -= use
      d[cb + D_COUNT]! -= use
      d[ob + D_FLAGS]! |= use === 2 ? FLAG_OPEN_STRONG : FLAG_OPEN_EM
      d[cb + D_FLAGS]! |= use === 2 ? FLAG_CLOSE_STRONG : FLAG_CLOSE_EM
      const pairIdx = this.p.length / PAIR_STRIDE
      this.p.push(ch, found, closerIdx, use, 0)
      d[ob + (d[ob + D_OPEN1] === -1 ? D_OPEN1 : D_OPEN2)] = pairIdx
      d[cb + (d[cb + D_CLOSE1] === -1 ? D_CLOSE1 : D_CLOSE2)] = pairIdx

      for (let between = d[ob + D_NEXT]!; between !== -1 && between !== closerIdx;) {
        const nextBetween = d[between * DELIM_STRIDE + D_NEXT]!
        this.unlink(between)
        between = nextBetween
      }

      if (this.isExhausted(ob, ch)) {
        this.unlink(found)
      }
    }

    if (!closerCanOpen || this.isExhausted(cb, ch)) {
      this.unlink(closerIdx)
    }
  }

  flush(assumeFutureUnderClose = false): string {
    if (this.parts.length === 0) {
      return ''
    }
    if (this.d.length > 0) {
      const hasStar = this.p.length > 0 && (this.hasAnyStar ??= this.text.includes('*'))
      materializeDelimiterParts(
        this.text,
        this.parts,
        this.d,
        this.p,
        hasStar,
        this.starCursor,
        0,
        0,
        assumeFutureUnderClose
      )
    }
    const result = this.parts.join('')
    this.resetBatch()
    return result
  }

  release(): void {
    this.text = ''
    this.resetBatch()
    if (!this.oversized && streamPool.length < MAX_POOLED_STREAMS) {
      streamPool.push(this)
    }
  }
}

const streamPool: InlineDelimiterStream[] = []

export function acquireDelimiterStream(
  text: string,
  allowLineBreaks: boolean
): InlineDelimiterStream {
  return (streamPool.pop() ?? new InlineDelimiterStream()).init(text, allowLineBreaks)
}
