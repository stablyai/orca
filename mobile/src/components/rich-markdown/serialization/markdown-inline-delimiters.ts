import { canBareUrlCloseDelimiter, findMatchingOpener } from './markdown-emphasis-boundaries'
import {
  compactDelimiterSuffix,
  materializeDelimiterParts,
  MAX_EMPHASIS_DEPTH
} from './markdown-emphasis-emit'
import type { SearchCursor } from './markdown-inline-scanners'

export { UNDERSCORE_DELIMITER_ATTRIBUTE } from './markdown-emphasis-emit'

const DELIM_STRIDE = 15
const PAIR_STRIDE = 5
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

export type InlineDelimiterStream = {
  init(text: string, allowLineBreaks: boolean): InlineDelimiterStream
  open(): boolean
  buf(): boolean
  part(chunk: string): string
  url(ch: '*' | '_' | '~', s: number, e: number, l: number, u: number): boolean
  delim(
    ch: '*' | '_' | '~',
    s: number,
    e: number,
    o: boolean,
    c: boolean,
    l: number,
    u: number
  ): string
  flush(assumeFutureUnderClose?: boolean): string
  release(): void
}

const streamPool: InlineDelimiterStream[] = []

// Closure-based online CommonMark Appendix A delimiter resolver over two flat numeric arrays (`d` and `p`).
function createDelimiterStream(): InlineDelimiterStream {
  const parts: string[] = []
  const d: number[] = []
  const p: number[] = []
  const liveCharOpen = [0, 0, 0]
  const starCursor: SearchCursor = [-2, 0]
  const suffixStarCursor: SearchCursor = [-2, 0]
  let text = ''
  let allowLineBreaks = false
  let tail = -1
  let activeOpeners = 0
  let hasUnderLeftover = false
  let oversized = false
  let openersBottom: number[] | null = null
  let hasAnyStar: boolean | null = null
  let compactedPartsEnd = 0
  let nextCompactParts = FLUSH_PARTS_THRESHOLD
  let nextCompactDelims = FLUSH_DELIM_THRESHOLD * DELIM_STRIDE

  const resetBatch = () => {
    if (d.length > MAX_RETAINED_SLOTS || parts.length > MAX_RETAINED_SLOTS) {
      oversized = true
    }
    parts.length = d.length = p.length = 0
    tail = -1
    activeOpeners = compactedPartsEnd = 0
    nextCompactParts = FLUSH_PARTS_THRESHOLD
    nextCompactDelims = FLUSH_DELIM_THRESHOLD * DELIM_STRIDE
    liveCharOpen.fill(0)
    hasUnderLeftover = false
    openersBottom = null
  }

  const recordBottom = (slot: number, value: number) => {
    ;(openersBottom ??= Array.from({ length: 49 }, () => -1))[slot] = value
  }
  const unlink = (idx: number) => {
    const base = idx * DELIM_STRIDE
    const flags = d[base + D_FLAGS]!
    if ((flags & FLAG_LINKED) === 0) {
      return
    }
    d[base + D_FLAGS] = flags & ~FLAG_LINKED
    if ((flags & FLAG_CAN_OPEN) !== 0) {
      activeOpeners--
      liveCharOpen[d[base + D_CHAR]!]!--
    }
    // Only open-side `_` leftovers care about future unmatched `_` closers on mid-stream flush.
    if (d[base + D_CHAR] === 1 && d[base + D_COUNT]! > 0 && d[base + D_OPEN1] !== -1) {
      hasUnderLeftover = true
    }
    const prev = d[base + D_PREV]!
    const next = d[base + D_NEXT]!
    if (prev !== -1) {
      d[prev * DELIM_STRIDE + D_NEXT] = next
    }
    if (next !== -1) {
      d[next * DELIM_STRIDE + D_PREV] = prev
    } else {
      tail = prev
    }
  }

  const isExhausted = (base: number, ch: number) => {
    const f = d[base + D_FLAGS]!
    return (
      d[base + D_COUNT] === 0 ||
      ((f & FLAG_OPEN_STRONG) !== 0 && (ch === 2 || (f & FLAG_OPEN_EM) !== 0))
    )
  }

  const resolveCloser = (closerIdx: number) => {
    const cb = closerIdx * DELIM_STRIDE
    const ch = d[cb + D_CHAR]!
    const closerCanOpen = (d[cb + D_FLAGS]! & FLAG_CAN_OPEN) !== 0

    while (d[cb + D_COUNT]! > 0) {
      const cFlags = d[cb + D_FLAGS]!
      const closeStrong = (cFlags & FLAG_CLOSE_STRONG) !== 0
      if (ch === 2 ? closeStrong : closeStrong && (cFlags & FLAG_CLOSE_EM) !== 0) {
        break
      }
      const [found, use, bottomSlot] = findMatchingOpener(d, closerIdx, openersBottom)
      if (found === -1) {
        recordBottom(bottomSlot, closerIdx - 1)
        break
      }
      const ob = found * DELIM_STRIDE
      d[ob + D_COUNT]! -= use
      d[cb + D_COUNT]! -= use
      if (d[ob + D_COUNT] === 1 && openersBottom && ch < 2) {
        for (let k = ch * 24 + 18, end = k + 6; k < end; k++) {
          if (openersBottom[k]! >= found) {
            openersBottom[k] = found - 1
          }
        }
      }
      d[ob + D_FLAGS]! |= use === 2 ? FLAG_OPEN_STRONG : FLAG_OPEN_EM
      d[cb + D_FLAGS]! |= use === 2 ? FLAG_CLOSE_STRONG : FLAG_CLOSE_EM
      const pairIdx = p.length / PAIR_STRIDE
      p.push(ch, found, closerIdx, use, 0)
      d[ob + (d[ob + D_OPEN1] === -1 ? D_OPEN1 : D_OPEN2)] = pairIdx
      d[cb + (d[cb + D_CLOSE1] === -1 ? D_CLOSE1 : D_CLOSE2)] = pairIdx

      for (let between = d[ob + D_NEXT]!; between !== -1 && between !== closerIdx;) {
        const nextBetween = d[between * DELIM_STRIDE + D_NEXT]!
        unlink(between)
        between = nextBetween
      }
      if (isExhausted(ob, ch)) {
        unlink(found)
      }
    }
    if (!closerCanOpen || isExhausted(cb, ch)) {
      unlink(closerIdx)
    }
  }

  const flush = (assumeFutureUnderClose = false): string => {
    if (parts.length === 0) {
      return ''
    }
    if (d.length > 0) {
      const hasStar = p.length > 0 && (hasAnyStar ??= text.includes('*'))
      materializeDelimiterParts(
        text,
        parts,
        d,
        p,
        hasStar,
        starCursor,
        0,
        0,
        assumeFutureUnderClose
      )
    }
    const result = parts.join('')
    resetBatch()
    return result
  }

  const flushOrCompact = (): string => {
    if (activeOpeners === 0) {
      return flush(hasUnderLeftover)
    }
    if (activeOpeners < MAX_EMPHASIS_DEPTH && tail >= 0) {
      compactedPartsEnd = compactDelimiterSuffix(
        text,
        parts,
        d,
        p,
        tail,
        compactedPartsEnd,
        liveCharOpen[0]! > 0,
        liveCharOpen[0] === 0 && liveCharOpen[1] === 0 && !hasUnderLeftover,
        () => (hasAnyStar ??= text.includes('*')),
        suffixStarCursor,
        openersBottom,
        FLUSH_PARTS_THRESHOLD
      )
    }
    nextCompactParts = parts.length + FLUSH_PARTS_THRESHOLD
    nextCompactDelims = d.length + FLUSH_DELIM_THRESHOLD * DELIM_STRIDE
    return ''
  }

  const stream: InlineDelimiterStream = {
    init(nextText, nextAllowLineBreaks) {
      text = nextText
      allowLineBreaks = nextAllowLineBreaks
      oversized = false
      hasAnyStar = null
      starCursor[0] = suffixStarCursor[0] = -2
      resetBatch()
      return stream
    },
    open: () => activeOpeners > 0,
    buf: () => parts.length > 0,
    part(chunk) {
      parts.push(chunk)
      return parts.length >= nextCompactParts ? flushOrCompact() : ''
    },
    url(char, start, end, lineId, underscoreId) {
      const ch = CHAR_CODE[char]
      if (liveCharOpen[ch] === 0) {
        return false
      }
      const res = canBareUrlCloseDelimiter(
        text,
        allowLineBreaks,
        d,
        tail,
        openersBottom,
        ch,
        char,
        start,
        end,
        lineId,
        underscoreId
      )
      if (res >= 0) {
        recordBottom(res, tail)
      }
      return res === -2
    },
    delim(char, textStart, textEnd, canOpen, canClose, lineId, underscoreId) {
      const ch = CHAR_CODE[char]
      const len = textEnd - textStart
      const idx = d.length / DELIM_STRIDE
      const prev = tail
      if (prev !== -1) {
        d[prev * DELIM_STRIDE + D_NEXT] = idx
      }
      tail = idx
      const flags = (canOpen ? FLAG_CAN_OPEN : 0) | (canClose ? FLAG_CAN_CLOSE : 0) | FLAG_LINKED
      d.push(
        ch,
        parts.push('') - 1,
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
        activeOpeners++
        liveCharOpen[ch]!++
      }
      if (canClose) {
        resolveCloser(idx)
      }
      return d.length >= nextCompactDelims || parts.length >= nextCompactParts
        ? flushOrCompact()
        : ''
    },
    flush,
    release() {
      text = ''
      resetBatch()
      if (!oversized && streamPool.length < MAX_POOLED_STREAMS) {
        streamPool.push(stream)
      }
    }
  }
  return stream
}

export function acquireDelimiterStream(
  text: string,
  allowLineBreaks: boolean
): InlineDelimiterStream {
  return (streamPool.pop() ?? createDelimiterStream()).init(text, allowLineBreaks)
}
