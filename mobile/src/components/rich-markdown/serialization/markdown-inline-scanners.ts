import type { MarkdownCodeSpanScanner } from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { isSafeUrlSlice } from './markdown-escaping'
import { isSpaceCode } from './markdown-emphasis-boundaries'

const BARE_URL_BODY = /[^\s<>]*/y

/** Monotonic search cursor tuple `[pos, noMatchFrom]` so failed image/link scans never rescan the same suffix. */
export type SearchCursor = [number, number]
type ScannedBracket = [number, number, boolean]

/** The `)` closing the `(` at an index, or null when nothing closes it. */
export type ParenCloseLookup = (openParen: number) => number | null

// markdown-it caps nesting at 32 too; with titles ending only at their `)`, the cap bounds failed scans to ~33 passes.
const MAX_DESTINATION_DEPTH = 32

/**
 * Closes a destination at its balanced `)`; a `"title"` after a space may hold any paren when `)` follows it.
 * A lone `(` falls back to the first `)`, as hrefs the writer saves raw (`a(b`, `C:\dir\`) need.
 */
export function createParenCloseLookup(text: string): ParenCloseLookup {
  let noQuoteFrom = text.length
  let noParenFrom = text.length
  let lastFrom = -1
  let lastFound = -1
  const closingQuote = (from: number): number => {
    if (from >= noQuoteFrom) {
      return -1
    }
    for (let i = from; i < text.length; i++) {
      const code = text.charCodeAt(i)
      if (code === 92 /* \ */) {
        i += 1
      } else if (code === 34 /* " */) {
        return i
      }
    }
    noQuoteFrom = from
    return -1
  }
  const titleEnd = (quote: number): number => {
    const close = closingQuote(quote + 1)
    if (close === -1) {
      return -1
    }
    let i = close + 1
    while (text.charCodeAt(i) === 32 || text.charCodeAt(i) === 9) {
      i++
    }
    return text.charCodeAt(i) === 41 /* ) */ ? i : -1
  }
  // No backslash escapes: the reader never unescapes an href, and the writer never escapes one.
  const balancedClose = (openParen: number): { at: number; title: boolean } | null => {
    let depth = 0
    for (let i = openParen + 1; i < text.length; i++) {
      const code = text.charCodeAt(i)
      if (code === 40 /* ( */) {
        depth += 1
        if (depth > MAX_DESTINATION_DEPTH) {
          return null
        }
      } else if (code === 41 /* ) */) {
        if (depth === 0) {
          return { at: i, title: false }
        }
        depth -= 1
      } else if (code === 34 /* " */ && depth === 0 && isSpaceCode(text.charCodeAt(i - 1))) {
        const end = titleEnd(i)
        if (end !== -1) {
          return { at: end, title: true }
        }
      }
    }
    return null
  }
  const firstClose = (from: number): number | null => {
    if (from >= noParenFrom) {
      return null
    }
    // The first `)` after any start between a past search and its hit is that same hit.
    if (from >= lastFrom && from <= lastFound) {
      return lastFound
    }
    const close = text.indexOf(')', from)
    if (close === -1) {
      noParenFrom = from
      return null
    }
    lastFrom = from
    lastFound = close
    return close
  }
  return (openParen) => {
    const balanced = balancedClose(openParen)
    const first = balanced?.title ? null : firstClose(openParen + 1)
    if (!balanced || first === null) {
      return balanced?.at ?? first
    }
    // Balanced parens are part of an address, but not when words follow the first `)`: that `(` stood alone.
    return /\s/.test(text.slice(first, balanced.at)) ? first : balanced.at
  }
}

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

// Image scanner for `![alt](target)`: a monotonic `]` cursor, then the destination's own `)`.
export function scanImg(
  text: string,
  start: number,
  bracketCursor: SearchCursor,
  closeParenFor: ParenCloseLookup
): ScannedBracket | null {
  const altEnd = nextCharPos(text, ']', start + 2, bracketCursor)
  if (altEnd === -1 || text.charCodeAt(altEnd + 1) !== 40 /* ( */) {
    return null
  }
  const closeParen = closeParenFor(altEnd + 1)
  return closeParen !== null && closeParen > altEnd + 2
    ? [altEnd, closeParen, isSafeUrlSlice(text, altEnd + 2, closeParen)]
    : null
}

// Link scanner for `[label](target)` with nested `![alt](url)` and code spans.
export function scanLink(
  text: string,
  start: number,
  getCodeSpans: () => MarkdownCodeSpanScanner,
  closeParenFor: ParenCloseLookup,
  failedCodeSpans: Set<number> | null
): [ScannedBracket | null, number[] | null] {
  let i = start + 1
  const len = text.length
  let crossed: number[] | null = null
  while (i < len) {
    const code = text.charCodeAt(i)
    if (code === 92 /* \ */) {
      const next = text.charCodeAt(i + 1)
      i += next === 92 || next === 91 ? 2 : 1
    } else if (code === 96 /* ` */) {
      if (failedCodeSpans?.has(i)) {
        return [null, crossed]
      }
      const spanEnd = getCodeSpans().findSpanEnd(i)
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
      const imgClose = closeParenFor(altEnd + 1)
      if (imgClose === null || imgClose <= altEnd + 2) {
        return [null, crossed]
      }
      i = imgClose + 1
    } else if (code === 91 /* [ */) {
      return [null, crossed]
    } else if (code === 93 /* ] */) {
      if (i === start + 1 || text.charCodeAt(i + 1) !== 40 /* ( */) {
        return [null, crossed]
      }
      const closeParen = closeParenFor(i + 1)
      if (closeParen === null || closeParen <= i + 2) {
        return [null, crossed]
      }
      return [[i, closeParen, isSafeUrlSlice(text, i + 2, closeParen)], null]
    } else {
      i++
    }
  }
  return [null, crossed]
}

// Fast native sticky regex when no emphasis is open; O(URL length) delimiter-aware loop when open.
export function scanUrl(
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
