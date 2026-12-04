import type { MarkdownCodeSpanScanner } from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { isSafeUrlSlice } from './markdown-escaping'
import { isSpaceCode } from './markdown-emphasis-boundaries'

const BARE_URL_BODY = /[^\s<>]*/y

/** Monotonic search cursor tuple `[pos, noMatchFrom]` so failed image/link scans never rescan the same suffix. */
export type SearchCursor = [number, number]
type ScannedBracket = [number, number, boolean]

function nextCharPos(text: string, ch: string, from: number, cursor: SearchCursor): number {
  if (from >= cursor[1]) {
    return -1
  }
  if (cursor[0] < from) {
    const found = text.indexOf(ch, from)
    if (found === -1) {
      if (from < cursor[1]) {
        cursor[1] = from
      }
      return -1
    }
    cursor[0] = found
  }
  return cursor[0]
}

// O(n)-total image scanner matching `!\[[^\]]*\]\([^)]+\)` using monotonic `]` and `)` cursors.
export function scanImageEnd(
  text: string,
  start: number,
  bracketCursor: SearchCursor,
  parenCursor: SearchCursor
): ScannedBracket | null {
  const altEnd = nextCharPos(text, ']', start + 2, bracketCursor)
  if (altEnd === -1 || text.charCodeAt(altEnd + 1) !== 40 /* ( */) {
    return null
  }
  const closeParen = nextCharPos(text, ')', altEnd + 2, parenCursor)
  return closeParen > altEnd + 2
    ? [altEnd, closeParen, isSafeUrlSlice(text, altEnd + 2, closeParen)]
    : null
}

// Fast short-span backtick matcher (<= 64 chars) so short links like `[\`a\`](u)` avoid indexing a 1.5 MiB paragraph.
function findShortCodeSpanEnd(text: string, start: number): number | null {
  let i = start
  while (text.charCodeAt(i) === 96) {
    i++
  }
  const ticks = i - start
  for (const lim = Math.min(text.length, i + 64); i < lim;) {
    if (text.charCodeAt(i) !== 96) {
      i++
      continue
    }
    let e = i
    while (text.charCodeAt(e) === 96) {
      e++
    }
    if (e - i === ticks) {
      return e
    }
    i = e
  }
  return null
}

// O(n)-total link scanner matching `[label](target)` with nested `![alt](url)` and code spans.
export function scanLinkEnd(
  text: string,
  start: number,
  getCodeSpans: () => MarkdownCodeSpanScanner,
  parenCursor: SearchCursor,
  failedCodeSpans: Set<number> | null
): [ScannedBracket | null, number[] | null] {
  let i = start + 1
  const len = text.length
  const localParen: SearchCursor = [parenCursor[0], parenCursor[1]]
  let crossed: number[] | null = null
  try {
    while (i < len) {
      const code = text.charCodeAt(i)
      if (code === 92 /* \ */) {
        const next = text.charCodeAt(i + 1)
        i += next === 92 || next === 91 ? 2 : 1
      } else if (code === 96 /* ` */) {
        if (failedCodeSpans?.has(i)) {
          return [null, crossed]
        }
        const spanEnd = findShortCodeSpanEnd(text, i) ?? getCodeSpans().findSpanEnd(i)
        if (spanEnd !== null) {
          ;(crossed ??= []).push(i)
          i = spanEnd
        } else {
          while (text.charCodeAt(i) === 96) {
            i++
          }
        }
      } else if (code === 33 /* ! */ && text.charCodeAt(i + 1) === 91 /* [ */) {
        let altEnd = i + 2
        while (altEnd < len) {
          const c = text.charCodeAt(altEnd)
          if (c === 92 && text.charCodeAt(altEnd + 1) === 91) {
            altEnd += 2
          } else if (c === 93 || c === 91) {
            break
          } else {
            altEnd++
          }
        }
        if (text.charCodeAt(altEnd) !== 93 || text.charCodeAt(altEnd + 1) !== 40) {
          return [null, crossed]
        }
        const imgClose = nextCharPos(text, ')', altEnd + 2, localParen)
        if (imgClose <= altEnd + 2) {
          return [null, crossed]
        }
        i = imgClose + 1
      } else if (code === 91 /* [ */) {
        return [null, crossed]
      } else if (code === 93 /* ] */) {
        if (i === start + 1 || text.charCodeAt(i + 1) !== 40 /* ( */) {
          return [null, crossed]
        }
        const closeParen = nextCharPos(text, ')', i + 2, localParen)
        if (closeParen <= i + 2) {
          return [null, crossed]
        }
        parenCursor[0] = localParen[0]
        return [[i, closeParen, isSafeUrlSlice(text, i + 2, closeParen)], null]
      } else {
        i++
      }
    }
    return [null, crossed]
  } finally {
    if (localParen[1] < parenCursor[1]) {
      parenCursor[1] = localParen[1]
    }
  }
}

// Fast native sticky regex when no emphasis is open; O(URL length) delimiter-aware loop when open.
export function scanBareUrlEnd(
  text: string,
  schemeEnd: number,
  canCloseAt: ((char: '*' | '_' | '~', start: number, end: number) => boolean) | null
): number {
  if (!canCloseAt) {
    BARE_URL_BODY.lastIndex = schemeEnd
    BARE_URL_BODY.exec(text)
    return BARE_URL_BODY.lastIndex
  }
  for (let i = schemeEnd; i < text.length;) {
    const code = text.charCodeAt(i)
    if (code === 60 || code === 62 || isSpaceCode(code)) {
      return i
    }
    if (code === 42 || code === 95 || code === 126) {
      if (code !== 126) {
        let bs = 0
        while (i - 1 - bs >= schemeEnd && text.charCodeAt(i - 1 - bs) === 92) {
          bs++
        }
        if (bs % 2 === 1) {
          i++
          continue
        }
      }
      let runEnd = i + 1
      while (text.charCodeAt(runEnd) === code) {
        runEnd++
      }
      if (canCloseAt(code === 42 ? '*' : code === 95 ? '_' : '~', i, runEnd)) {
        return i
      }
      i = runEnd
    } else {
      i++
    }
  }
  return text.length
}
