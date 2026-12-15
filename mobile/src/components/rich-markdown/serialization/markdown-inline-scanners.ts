import type { MarkdownCodeSpanScanner } from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { isSafeUrlSlice } from './markdown-escaping'
import { isSpaceCode } from './markdown-emphasis-boundaries'

const BARE_URL_BODY = /[^\s<>]*/y

/** Monotonic search cursor tuple `[pos, noMatchFrom]` so failed image/link scans never rescan the same suffix. */
export type SearchCursor = [number, number]
type ScannedBracket = [number, number, boolean]

/** Matched `)` for a `(` index, ignoring backslash escapes; built on first lookup. */
export type ParenCloseLookup = (openParen: number) => number | null

export function createParenCloseLookup(text: string): ParenCloseLookup {
  let pairs: Map<number, number> | null = null
  const build = () => {
    const built = new Map<number, number>()
    const opens: number[] = []
    const marked: boolean[] = []
    const destinations: boolean[] = []
    let quoteOpen = false
    let prevCloseBracket = false
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      if (code === 92 /* \ */) {
        i += 1
        prevCloseBracket = false
      } else if (quoteOpen) {
        if (code === 34 /* " */) {
          quoteOpen = false
        }
        prevCloseBracket = false
      } else if (code === 34 /* " */) {
        if (destinations[destinations.length - 1]) {
          quoteOpen = true
        }
        prevCloseBracket = false
      } else if (code === 40 /* ( */) {
        const isLink = prevCloseBracket
        opens.push(i)
        marked.push(isLink)
        // Titles may hold unbalanced parens, so quoted text inside a link destination never nests.
        destinations.push(isLink || destinations[destinations.length - 1] === true)
        prevCloseBracket = false
      } else if (code === 41 /* ) */ && opens.length > 0) {
        const open = opens.pop()!
        const isLink = marked.pop()!
        destinations.pop()
        if (isLink) {
          built.set(open, i)
        }
        prevCloseBracket = false
      } else {
        prevCloseBracket = code === 93 /* ] */
      }
    }
    return built
  }
  return (openParen) => {
    pairs ??= build()
    return pairs.get(openParen) ?? null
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

// O(n)-total image scanner matching `!\[[^\]]*\]\([^)]+\)` using monotonic `]` and `)` cursors.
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

// O(n)-total link scanner matching `[label](target)` with nested `![alt](url)` and code spans.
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
