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
 * Closes an unspaced destination at its balanced `)`, and a `"title"` after a space at the `)` right after it.
 * Otherwise the first `)` closes it, as before: the writer saves hrefs raw (`a(b`, `C:\dir\`, `my notes (draft`).
 */
export function createParenCloseLookup(text: string): ParenCloseLookup {
  let noQuoteFrom = text.length
  let noParenFrom = text.length
  let lastFrom = -1
  let lastFound = -1
  // Many `![` or `[` can share one `](`, so each destination is scanned once.
  let closes: Map<number, number | null> | null = null
  // Titles read as linkTarget splits them: `"` to the next `"`, then `)` right after.
  const titleEnd = (quote: number): number => {
    if (quote + 1 >= noQuoteFrom) {
      return -1
    }
    const close = text.indexOf('"', quote + 1)
    if (close === -1) {
      noQuoteFrom = quote + 1
      return -1
    }
    return text.charCodeAt(close + 1) === 41 /* ) */ ? close + 1 : -1
  }
  // No backslash escapes: the reader never unescapes an href, and the writer never escapes one.
  const balancedClose = (openParen: number): { at: number; title: boolean } | null => {
    let depth = 0
    // linkTarget splits a title only off one unspaced word, so none starts before it or after a second word.
    let spaced = false
    let secondWord = isSpaceCode(text.charCodeAt(openParen + 1))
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
      } else if (
        code === 34 /* " */ &&
        depth === 0 &&
        !secondWord &&
        isSpaceCode(text.charCodeAt(i - 1))
      ) {
        const end = titleEnd(i)
        if (end !== -1) {
          return { at: end, title: true }
        }
      }
      if (isSpaceCode(code)) {
        spaced = true
      } else if (spaced) {
        secondWord = true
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
  const close = (openParen: number): number | null => {
    const balanced = balancedClose(openParen)
    const first = balanced?.title ? null : firstClose(openParen + 1)
    if (!balanced || first === null) {
      return balanced?.at ?? first
    }
    // A spaced address can't tell a paren group from a lone `(` and the prose after it, so it keeps the first `)`.
    return /\s/.test(text.slice(openParen + 1, balanced.at)) ? first : balanced.at
  }
  return (openParen) => {
    closes ??= new Map()
    if (!closes.has(openParen)) {
      closes.set(openParen, close(openParen))
    }
    return closes.get(openParen) ?? null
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

// GFM trims trailing sentence punctuation and unmatched closing parens/brackets off a bare URL.
function trimBareUrlEnd(text: string, start: number, end: number): number {
  let openParen = 0
  let closeParen = 0
  let openBracket = 0
  let closeBracket = 0
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i)
    if (code === 40) {
      openParen++
    } else if (code === 41) {
      closeParen++
    } else if (code === 91) {
      openBracket++
    } else if (code === 93) {
      closeBracket++
    }
  }
  while (end > start) {
    const code = text.charCodeAt(end - 1)
    if (code === 41) {
      if (closeParen <= openParen) {
        break
      }
      closeParen--
    } else if (code === 93) {
      if (closeBracket <= openBracket) {
        break
      }
      closeBracket--
    } else if (
      code !== 33 &&
      code !== 34 &&
      code !== 39 &&
      code !== 42 &&
      code !== 44 &&
      code !== 46 &&
      code !== 58 &&
      code !== 59 &&
      code !== 63 &&
      code !== 95 &&
      code !== 126
    ) {
      break
    }
    end--
  }
  return end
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
    return trimBareUrlEnd(text, schemeEnd, BARE_URL_BODY.lastIndex)
  }
  for (let i = schemeEnd; i < text.length;) {
    const code = text.charCodeAt(i)
    if (code === 60 || code === 62 || isSpaceCode(code)) {
      return trimBareUrlEnd(text, schemeEnd, i)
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
        return trimBareUrlEnd(text, schemeEnd, i)
      }
      i = runEnd
    } else {
      i++
    }
  }
  return trimBareUrlEnd(text, schemeEnd, text.length)
}
