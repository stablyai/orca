import { DELIM_STRIDE, isSpaceAt, PAIR_STRIDE } from './markdown-emphasis-boundaries'
import type { SearchCursor } from './markdown-inline-scanners'

/** Preserves `_`/`__` on save when underscore emphasis holds `*`, sits beside `*`, or sits inside `*`. */
export const UNDERSCORE_DELIMITER_ATTRIBUTE = 'data-emphasis-delimiter'

// Well below Chromium/WebKit's ~512-level HTML parser flattening limit so deep runs never lose source delimiters.
export const MAX_EMPHASIS_DEPTH = 16

const D_CHAR = 0
const D_PART = 1
const D_START = 2
const D_END = 3
const D_COUNT = 5
const D_FLAGS = 6
const D_OPEN1 = 11
const D_OPEN2 = 12
const D_CLOSE1 = 13
const D_CLOSE2 = 14

const P_CHAR = 0
const P_OPEN = 1
const P_CLOSE = 2
const P_USE = 3
const P_SKIPPED = 4

const FLAG_CAN_OPEN = 1
const FLAG_CAN_CLOSE = 2

const CHAR_STR = ['*', '_', '~'] as const

// Materialize matched delimiter runs into `parts` in one outer-to-inner pass, enforcing MAX_EMPHASIS_DEPTH
// and attaching `UNDERSCORE_DELIMITER_ATTRIBUTE` only where saving as `*`/`**` would change meaning.
export function materializeDelimiterParts(
  text: string,
  parts: string[],
  d: number[],
  p: number[],
  hasStar: boolean,
  starCursor: SearchCursor,
  fromDelim = 0,
  fromPair = 0,
  assumeFutureUnderClose = false
): void {
  const delimCount = d.length / DELIM_STRIDE
  if (p.length <= fromPair * PAIR_STRIDE) {
    for (let idx = fromDelim; idx < delimCount; idx++) {
      const base = idx * DELIM_STRIDE
      parts[d[base + D_PART]!] = CHAR_STR[d[base + D_CHAR]!]!.repeat(d[base + D_COUNT]!)
    }
    return
  }

  let firstUnmatchedUnderOpen = -1
  let lastUnmatchedUnderClose = -1
  let firstUnmatchedStarOpen = -1
  let lastUnmatchedStarClose = -1
  for (let i = fromDelim; i < delimCount; i++) {
    const base = i * DELIM_STRIDE
    if (d[base + D_COUNT] === 0) {
      continue
    }
    const ch = d[base + D_CHAR]!
    const f = d[base + D_FLAGS]!
    const fullyUnmatched = d[base + D_OPEN1] === -1 && d[base + D_CLOSE1] === -1
    if (ch === 1 && fullyUnmatched) {
      if ((f & FLAG_CAN_OPEN) !== 0 && firstUnmatchedUnderOpen === -1) {
        firstUnmatchedUnderOpen = i
      }
      if ((f & FLAG_CAN_CLOSE) !== 0) {
        lastUnmatchedUnderClose = i
      }
    } else if (ch === 0) {
      if ((f & FLAG_CAN_OPEN) !== 0 && firstUnmatchedStarOpen === -1) {
        firstUnmatchedStarOpen = i
      }
      if ((f & FLAG_CAN_CLOSE) !== 0) {
        lastUnmatchedStarClose = i
      }
    }
  }

  let depth = 0
  let starDepth = 0
  const rangeHasStar = (start: number, end: number): boolean => {
    if (!hasStar) {
      return false
    }
    if (starCursor[0] === -2 || (starCursor[0] !== -1 && starCursor[0] < start)) {
      starCursor[0] = text.indexOf('*', start)
    }
    return starCursor[0] !== -1 && starCursor[0] < end
  }

  const emitOpenTag = (idx: number, pairIdx: number): string => {
    const pb = pairIdx * PAIR_STRIDE
    const ch = p[pb + P_CHAR]!
    const use = p[pb + P_USE]!
    depth++
    if (ch === 0) {
      starDepth++
    }
    const tag = ch === 2 ? 's' : use === 2 ? 'strong' : 'em'
    let attr = ''
    if (ch === 1) {
      const ob = idx * DELIM_STRIDE
      const closeIdx = p[pb + P_CLOSE]!
      const cb = closeIdx * DELIM_STRIDE
      const openLeftover = d[ob + D_COUNT]! > 0
      const closeLeftover = d[cb + D_COUNT]! > 0
      const openNonSpaceBefore = !isSpaceAt(text, d[ob + D_START]!, true, false)
      const closeNonSpaceAfter = !isSpaceAt(text, d[cb + D_END]!, false, false)
      const leftoverRisk =
        (openLeftover && closeLeftover) ||
        (openLeftover &&
          (openNonSpaceBefore || assumeFutureUnderClose || lastUnmatchedUnderClose > closeIdx)) ||
        (closeLeftover &&
          (closeNonSpaceAfter || (firstUnmatchedUnderOpen !== -1 && firstUnmatchedUnderOpen < idx)))
      const unmatchedStarRisk =
        (firstUnmatchedStarOpen !== -1 && firstUnmatchedStarOpen < idx && openNonSpaceBefore) ||
        (lastUnmatchedStarClose > closeIdx && closeNonSpaceAfter)
      if (
        leftoverRisk ||
        unmatchedStarRisk ||
        (hasStar &&
          (starDepth > 0 ||
            rangeHasStar(d[ob + D_END]!, d[cb + D_START]!) ||
            text[d[ob + D_START]! - 1] === '*' ||
            text[d[cb + D_END]!] === '*'))
      ) {
        attr = ` ${UNDERSCORE_DELIMITER_ATTRIBUTE}="${use === 2 ? '__' : '_'}"`
      }
    }
    return `<${tag}${attr}>`
  }

  const emitCloseTag = (pairIdx: number): string => {
    const pb = pairIdx * PAIR_STRIDE
    const ch = p[pb + P_CHAR]!
    const use = p[pb + P_USE]!
    depth--
    if (ch === 0) {
      starDepth--
    }
    return ch === 2 ? '</s>' : use === 2 ? '</strong>' : '</em>'
  }

  for (let idx = fromDelim; idx < delimCount; idx++) {
    const base = idx * DELIM_STRIDE
    const chStr = CHAR_STR[d[base + D_CHAR]!]!
    const emitClose = (pairIdx: number): string => {
      if (pairIdx === -1) {
        return ''
      }
      const pb = pairIdx * PAIR_STRIDE
      return p[pb + P_SKIPPED] ? chStr.repeat(p[pb + P_USE]!) : emitCloseTag(pairIdx)
    }
    let out = emitClose(d[base + D_CLOSE1]!) + emitClose(d[base + D_CLOSE2]!)
    let naturalLeftover = d[base + D_COUNT]!
    const o2 = d[base + D_OPEN2]!
    const o1 = d[base + D_OPEN1]!
    let o2Tag = ''
    let o1InnerSkip = 0
    if (o2 !== -1) {
      const pb = o2 * PAIR_STRIDE
      if (depth >= MAX_EMPHASIS_DEPTH) {
        p[pb + P_SKIPPED] = 1
        naturalLeftover += p[pb + P_USE]!
      } else {
        o2Tag = emitOpenTag(idx, o2)
      }
    }
    let o1Tag = ''
    if (o1 !== -1) {
      const pb = o1 * PAIR_STRIDE
      if (depth >= MAX_EMPHASIS_DEPTH) {
        p[pb + P_SKIPPED] = 1
        if (o2Tag) {
          o1InnerSkip = p[pb + P_USE]!
        } else {
          naturalLeftover += p[pb + P_USE]!
        }
      } else {
        o1Tag = emitOpenTag(idx, o1)
      }
    }
    if (naturalLeftover > 0) {
      out += chStr.repeat(naturalLeftover)
    }
    out += o2Tag
    if (o1InnerSkip > 0) {
      out += chStr.repeat(o1InnerSkip)
    }
    out += o1Tag
    parts[d[base + D_PART]!] = out
  }
}

// Collapse resolved pairs strictly after the last live opener so an unclosed opener
// (e.g. `_open ` + 100k `**a** `) never retains millions of resolved delimiter slots until EOF.
export function compactDelimiterSuffix(
  text: string,
  parts: string[],
  d: number[],
  p: number[],
  tail: number,
  compactedPartsEnd: number,
  hasLiveStar: boolean,
  canCompactAllUnder: boolean,
  getHasStar: () => boolean,
  openersBottom: number[] | null,
  partsThreshold: number
): number {
  const delimCount = d.length / DELIM_STRIDE
  const pairCount = p.length / PAIR_STRIDE
  const tb = tail * DELIM_STRIDE
  let fromDelim = tail + 1
  const tOpen1 = d[tb + D_OPEN1]!
  const tOpen2 = d[tb + D_OPEN2]!
  if (tOpen1 !== -1) {
    fromDelim = Math.max(fromDelim, p[tOpen1 * PAIR_STRIDE + P_CLOSE]! + 1)
  }
  if (tOpen2 !== -1) {
    fromDelim = Math.max(fromDelim, p[tOpen2 * PAIR_STRIDE + P_CLOSE]! + 1)
  }
  while (fromDelim < delimCount && d[fromDelim * DELIM_STRIDE + D_PART]! < compactedPartsEnd) {
    fromDelim++
  }
  let fromPair = pairCount
  while (fromPair > 0) {
    const pb = (fromPair - 1) * PAIR_STRIDE
    const pOpen = p[pb + P_OPEN]!
    if (pOpen < fromDelim) {
      break
    }
    if (!canCompactAllUnder && p[pb + P_CHAR] === 1) {
      const pClose = p[pb + P_CLOSE]!
      if (
        hasLiveStar ||
        d[pOpen * DELIM_STRIDE + D_COUNT]! > 0 ||
        d[pClose * DELIM_STRIDE + D_COUNT]! > 0 ||
        getHasStar()
      ) {
        fromDelim = Math.max(fromDelim, pClose + 1)
        break
      }
    }
    fromPair--
  }
  // Never start compaction inside a retained pair whose close sits past the adjusted `fromDelim`.
  while (fromPair < pairCount) {
    const pb = fromPair * PAIR_STRIDE
    if (p[pb + P_OPEN]! >= fromDelim) {
      break
    }
    if (p[pb + P_CLOSE]! >= fromDelim) {
      fromDelim = p[pb + P_CLOSE]! + 1
    }
    fromPair++
  }
  if (delimCount - fromDelim < 256) {
    // Only collapse trailing plain parts strictly after the last retained delimiter so no `D_PART` is invalidated.
    const safePartStart = Math.max(
      delimCount > 0 ? d[(delimCount - 1) * DELIM_STRIDE + D_PART]! + 1 : 0,
      compactedPartsEnd
    )
    if (parts.length - safePartStart >= partsThreshold) {
      const chunk = parts.slice(safePartStart).join('')
      parts.length = safePartStart
      parts.push(chunk)
      return parts.length
    }
    return compactedPartsEnd
  }
  const fromPart = d[fromDelim * DELIM_STRIDE + D_PART]!
  const hasStar = pairCount > fromPair && getHasStar()
  // Use a fresh cursor per suffix compaction so forward-only scans never poison the final flush cursor.
  materializeDelimiterParts(text, parts, d, p, hasStar, [-2, 0], fromDelim, fromPair)
  const chunk = parts.slice(fromPart).join('')
  parts.length = fromPart
  parts.push(chunk)
  d.length = fromDelim * DELIM_STRIDE
  p.length = fromPair * PAIR_STRIDE
  if (openersBottom) {
    const cap = fromDelim - 1
    for (let i = 0; i < openersBottom.length; i++) {
      if (openersBottom[i]! > cap) {
        openersBottom[i] = cap
      }
    }
  }
  return parts.length
}
