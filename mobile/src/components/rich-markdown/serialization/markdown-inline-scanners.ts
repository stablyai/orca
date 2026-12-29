import type { MarkdownCodeSpanScanner } from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { findProseUrlEnd } from '../../../../../src/shared/text/prose-url-boundary'
import { entityStartBefore, isSafeUrlSlice } from './markdown-escaping'
import { isSpaceCode } from './markdown-emphasis-boundaries'
import { SPELLED_ANGLE } from './markdown-spelled-angles'

const BARE_URL_END = new RegExp(`[\\s<>]|${SPELLED_ANGLE.source}`, 'gi')
const SPELLED_ANGLE_AT = new RegExp(SPELLED_ANGLE, 'iy')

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

function skipBracketBackslash(text: string, i: number): number {
  const next = text.charCodeAt(i + 1)
  return next === 92 || next === 91 || next === 93 ? i + 2 : i + 1
}

// Monotonic next unescaped `]`: caches the verified unescaped position so repeated `![` openers stay O(n).
function nextUnescapedCloseBracket(text: string, from: number, cursor: SearchCursor): number {
  if (from >= cursor[1]) {
    return -1
  }
  if (cursor[0] >= from) {
    return cursor[0]
  }
  for (let pos = text.indexOf(']', from); pos !== -1; pos = text.indexOf(']', pos + 1)) {
    if (!oddBackslashesBefore(text, from, pos)) {
      cursor[0] = pos
      return pos
    }
  }
  if (from < cursor[1]) {
    cursor[1] = from
  }
  return -1
}

// Image scanner for `![alt](target)`: a monotonic unescaped `]` cursor, then the destination's own `)`.
export function scanImg(
  text: string,
  start: number,
  bracketCursor: SearchCursor,
  closeParenFor: ParenCloseLookup
): ScannedBracket | null {
  const altEnd = nextUnescapedCloseBracket(text, start + 2, bracketCursor)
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
      i = skipBracketBackslash(text, i)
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
        if (c === 92 /* \ */) {
          altEnd = skipBracketBackslash(text, altEnd)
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

function oddBackslashesBefore(text: string, start: number, index: number): boolean {
  let count = 0
  while (index - 1 - count >= start && text.charCodeAt(index - 1 - count) === 92) {
    count++
  }
  return count % 2 === 1
}

// What GFM leaves outside a bare URL's link when the URL ends with it.
const SENTENCE_PUNCTUATION = '!"\'*,.:;?_~'

/**
 * Where the link of a bare URL ends, given the URL as the reader shows it: before trailing sentence punctuation
 * and unmatched closing brackets, as GFM reads it. A URL left with no address, or one that cannot be saved bare, stays whole.
 */
export function bareUrlLinkEnd(markedUrl: string): number {
  // The serializer's tail marker is not part of the host or path.
  const url = markedUrl.replace(/^(https?:\/\/)\0\d+\//, '$1')
  if (/[\s<]/.test(url)) {
    return markedUrl.length
  }
  const proseEnd = findProseUrlEnd(url)
  const end =
    (proseEnd === -1 ? null : addressEnd(url, proseEnd)) ??
    addressEnd(url, url.length) ??
    url.length
  return end + markedUrl.length - url.length
}

/** Where the address ends, without the punctuation just before `end`, or null when none is left. */
function addressEnd(url: string, end: number): number | null {
  const schemeEnd = url.indexOf('//') + 2
  let parens = 0
  let brackets = 0
  for (let i = schemeEnd; i < end; i++) {
    const code = url.charCodeAt(i)
    if (code === 40 || code === 41) {
      parens += code === 40 ? 1 : -1
    } else if (code === 91 || code === 93) {
      brackets += code === 91 ? 1 : -1
    }
  }
  while (end > schemeEnd) {
    const code = url.charCodeAt(end - 1)
    if (code === 41 /* ) */) {
      if (parens >= 0) {
        break
      }
      parens++
    } else if (code === 93 /* ] */) {
      if (brackets >= 0) {
        break
      }
      brackets++
    } else if (
      !SENTENCE_PUNCTUATION.includes(url[end - 1]!) ||
      // A backslash-escaped `*` or `_` is the URL's own character, as it is to the scan that got here.
      ((code === 42 || code === 95) && oddBackslashesBefore(url, schemeEnd, end - 1)) ||
      // Text spelled like a reference stays whole, or `&amp` and `;` would save as one and read back as `&`.
      entityStartBefore(url, end) !== -1
    ) {
      break
    }
    end--
  }
  // The page drops a NUL from text, so an address of nothing else counts as none.
  const noAddress =
    end === schemeEnd ||
    (url.charCodeAt(schemeEnd) === 0 && /^\0*$/.test(url.slice(schemeEnd, end)))
  return noAddress ? null : end
}

// Fast native regex when no emphasis is open; O(URL length) delimiter-aware loop when open.
// A `<` or `>` ends the URL however it is spelled.
export function scanUrl(
  text: string,
  schemeEnd: number,
  canCloseAt: ((char: '*' | '_' | '~', start: number, end: number) => boolean) | null
): number {
  if (!canCloseAt) {
    BARE_URL_END.lastIndex = schemeEnd
    return BARE_URL_END.exec(text)?.index ?? text.length
  }
  for (let i = schemeEnd; i < text.length;) {
    const code = text.charCodeAt(i)
    if (code === 60 || code === 62 || isSpaceCode(code)) {
      return i
    }
    if (code === 38 /* & */) {
      SPELLED_ANGLE_AT.lastIndex = i
      if (SPELLED_ANGLE_AT.test(text)) {
        return i
      }
    }
    if (code === 42 || code === 95 || code === 126) {
      if (code !== 126 && oddBackslashesBefore(text, schemeEnd, i)) {
        i++
        continue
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
