import type { MarkdownCodeSpanScanner } from '../../../../../src/shared/markdown/markdown-code-span-runs'
import { isSafeUrlSlice } from './markdown-escaping'
import { isSpaceCode } from './markdown-emphasis-boundaries'

const BARE_URL_BODY = /[^\s<>]*/y

/** Monotonic search cursor so failed image/link scans never rescan the same suffix. */
export type SearchCursor = {
  pos: number
  noMatchFrom?: number
}

function nextCharPos(text: string, ch: string, from: number, cursor: SearchCursor): number {
  if (cursor.noMatchFrom !== undefined && from >= cursor.noMatchFrom) {
    return -1
  }
  if (cursor.pos < from) {
    const found = text.indexOf(ch, from)
    if (found === -1) {
      cursor.noMatchFrom =
        cursor.noMatchFrom === undefined ? from : Math.min(cursor.noMatchFrom, from)
      return -1
    }
    cursor.pos = found
  }
  return cursor.pos
}

function mergeNoMatch(target: SearchCursor, source: SearchCursor): void {
  if (source.noMatchFrom !== undefined) {
    target.noMatchFrom =
      target.noMatchFrom === undefined
        ? source.noMatchFrom
        : Math.min(target.noMatchFrom, source.noMatchFrom)
  }
}

export type ScannedBracket = {
  labelEnd: number
  closeParen: number
  safe: boolean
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
  if (closeParen === -1 || closeParen === altEnd + 2) {
    return null
  }
  return {
    labelEnd: altEnd,
    closeParen,
    safe: isSafeUrlSlice(text, altEnd + 2, closeParen)
  }
}

// Fast short-span backtick matcher (<= 64 chars) so short links like `[\`a\`](u)` avoid indexing a 1.5 MiB paragraph.
function findShortCodeSpanEnd(text: string, start: number): number | null {
  const len = text.length
  let openEnd = start + 1
  while (openEnd < len && text.charCodeAt(openEnd) === 96) {
    openEnd++
  }
  const tickLen = openEnd - start
  const limit = Math.min(len, openEnd + 64)
  for (let i = openEnd; i < limit;) {
    if (text.charCodeAt(i) !== 96) {
      i++
      continue
    }
    let closeEnd = i + 1
    while (closeEnd < len && text.charCodeAt(closeEnd) === 96) {
      closeEnd++
    }
    if (closeEnd - i === tickLen) {
      return closeEnd
    }
    i = closeEnd
  }
  return null
}

// O(n)-total link scanner matching `[label](target)` with nested `![alt](url)` and code spans.
// Uses a local copy of `parenCursor` so failed lookahead never corrupts outer `scanImageEnd` cursors,
// and records failed code-span crossings so repeated backtick/bracket probes stay strictly O(n).
export function scanLinkEnd(
  text: string,
  start: number,
  getCodeSpans: () => MarkdownCodeSpanScanner,
  parenCursor: SearchCursor,
  failedCodeSpans: Set<number> | null
): { link: ScannedBracket | null; crossedSpans: number[] | null } {
  let i = start + 1
  const len = text.length
  const localParen: SearchCursor = {
    pos: parenCursor.pos,
    noMatchFrom: parenCursor.noMatchFrom
  }
  let crossedSpans: number[] | null = null
  while (i < len) {
    const code = text.charCodeAt(i)
    if (code === 92 /* \ */) {
      const next = text.charCodeAt(i + 1)
      i += next === 92 || next === 91 ? 2 : 1
      continue
    }
    if (code === 96 /* ` */) {
      if (failedCodeSpans?.has(i)) {
        return { link: null, crossedSpans }
      }
      const spanEnd = findShortCodeSpanEnd(text, i) ?? getCodeSpans().findSpanEnd(i)
      if (spanEnd !== null) {
        crossedSpans ??= []
        crossedSpans.push(i)
        i = spanEnd
        continue
      }
      while (i < len && text.charCodeAt(i) === 96) {
        i++
      }
      continue
    }
    if (code === 33 /* ! */ && text.charCodeAt(i + 1) === 91 /* [ */) {
      let altEnd = i + 2
      while (altEnd < len) {
        const c = text.charCodeAt(altEnd)
        if (c === 93 /* ] */ || c === 91 /* [ */) {
          break
        }
        altEnd++
      }
      if (altEnd >= len || text.charCodeAt(altEnd) !== 93 || text.charCodeAt(altEnd + 1) !== 40) {
        return { link: null, crossedSpans }
      }
      const imgClose = nextCharPos(text, ')', altEnd + 2, localParen)
      if (imgClose === -1 || imgClose === altEnd + 2) {
        mergeNoMatch(parenCursor, localParen)
        return { link: null, crossedSpans }
      }
      i = imgClose + 1
      continue
    }
    if (code === 91 /* [ */) {
      return { link: null, crossedSpans }
    }
    if (code === 93 /* ] */) {
      if (i === start + 1 || text.charCodeAt(i + 1) !== 40 /* ( */) {
        return { link: null, crossedSpans }
      }
      const closeParen = nextCharPos(text, ')', i + 2, localParen)
      if (closeParen === -1 || closeParen === i + 2) {
        mergeNoMatch(parenCursor, localParen)
        return { link: null, crossedSpans }
      }
      parenCursor.pos = localParen.pos
      mergeNoMatch(parenCursor, localParen)
      return {
        link: {
          labelEnd: i,
          closeParen,
          safe: isSafeUrlSlice(text, i + 2, closeParen)
        },
        crossedSpans: null
      }
    }
    i++
  }
  return { link: null, crossedSpans }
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
  const len = text.length
  let i = schemeEnd
  while (i < len) {
    const code = text.charCodeAt(i)
    if (code === 60 /* < */ || code === 62 /* > */ || isSpaceCode(code)) {
      break
    }
    if (code === 42 /* * */ || code === 95 /* _ */ || code === 126 /* ~ */) {
      if (code !== 126) {
        let bs = 0
        while (i - 1 - bs >= schemeEnd && text.charCodeAt(i - 1 - bs) === 92 /* \ */) {
          bs++
        }
        if (bs % 2 === 1) {
          i++
          continue
        }
      }
      let runEnd = i + 1
      while (runEnd < len && text.charCodeAt(runEnd) === code) {
        runEnd++
      }
      const ch = code === 42 ? '*' : code === 95 ? '_' : '~'
      if (canCloseAt(ch, i, runEnd)) {
        return i
      }
      i = runEnd
      continue
    }
    i++
  }
  return i
}
