// Linear scans for link destinations and code spans.

const LINK_SCHEME = /https?\\?:\\?\/\\?\//iy
const LINK_TITLE =
  /\s+(?:"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|\([^()\\]*(?:\\.[^()\\]*)*\))\s*\)/y
const LINK_CLOSE = /\s*\)/y
const WHITESPACE = /\s/

/** An image's `(destination "title")`, local paths included. It never scans past the next image, so it stays linear. */
export const IMAGE_DESTINATION = String.raw`\(\s*(?:\\\S|[^\s()\\]|\([^\s()]*\))+(?:${LINK_TITLE.source}|${LINK_CLOSE.source})`

// Surely a file or heading. `orca.dev`, `localhost:3000` and `//cdn.io/a` may be web addresses.
const LOCAL_START =
  /\s*<?(?:#|\.{0,2}\/(?!\/)|~\/|[a-z]:[\\/]|file:|(?!localhost\/)\.?[\p{L}\p{N}_-]+\/[^\s<>()]*\.[a-z])/iuy
const MAIL_START = /\s*(?:<(?=[^\s<>]*>))?mailto:([^\s<>()\\?&@]+@[^\s<>()\\?&@]+)(?=[\s>)])/iy
const PLAIN_DESTINATION = new RegExp(
  String.raw`\s*(?:<[^<>\n]+>|(?:\\\S|[^\s()\\]|\([^\s()]*\))+)(?:${LINK_TITLE.source}|${LINK_CLOSE.source})`,
  'y'
)

type LinkDestination = { url: string; end: number }
type LinkMatch = LinkDestination | { failedRunEnd: number }

function skipWhitespace(line: string, index: number): number {
  let i = index
  while (i < line.length && WHITESPACE.test(line[i]!)) {
    i += 1
  }
  return i
}

/** Parses an HTTP(S) link destination after `](` in one pass so unclosed runs stay linear. */
export function matchLinkDestination(line: string, destStart: number): LinkMatch | undefined {
  const start = skipWhitespace(line, destStart)
  if (line[start] === '<') {
    return matchAngleLinkDestination(line, start)
  }
  LINK_SCHEME.lastIndex = start
  if (!LINK_SCHEME.test(line)) {
    return undefined
  }
  const bodyStart = LINK_SCHEME.lastIndex
  let i = bodyStart
  let depth = 0
  let firstClose = -1
  let trailingBackslash = false

  while (i < line.length && !WHITESPACE.test(line[i]!)) {
    const ch = line[i]
    if (ch === '\\') {
      if (i + 1 < line.length && !WHITESPACE.test(line[i + 1]!)) {
        i += 2
        continue
      }
      trailingBackslash = true
      break
    }
    if (ch === '(') {
      // Stop before the next link so adjacent malformed destinations don't rescan the suffix.
      if (firstClose !== -1 && line[i - 1] === ']') {
        LINK_SCHEME.lastIndex = i + 1
        if (LINK_SCHEME.test(line)) {
          break
        }
      }
      depth += 1
      i += 1
      continue
    }
    if (ch === ')') {
      if (i === bodyStart) {
        return undefined
      }
      if (depth === 0) {
        return { url: line.slice(start, i), end: i + 1 }
      }
      depth -= 1
      if (firstClose === -1) {
        firstClose = i
      }
      i += 1
      continue
    }
    i += 1
  }

  if (i === bodyStart) {
    return undefined
  }
  if (!trailingBackslash && i < line.length && (depth === 0 || firstClose === -1)) {
    LINK_CLOSE.lastIndex = i
    if (LINK_CLOSE.test(line)) {
      return { url: line.slice(start, i), end: LINK_CLOSE.lastIndex }
    }
    LINK_TITLE.lastIndex = i
    if (LINK_TITLE.test(line)) {
      return { url: line.slice(start, i), end: LINK_TITLE.lastIndex }
    }
  }
  if (firstClose !== -1) {
    return { url: line.slice(start, firstClose), end: firstClose + 1 }
  }
  return { failedRunEnd: trailingBackslash ? i + 1 : i }
}

/** A file, heading or `mailto:` destination, which goes in as text. `open` is where its `[` or `![` is. */
export function matchPlainDestination(
  line: string,
  open: number,
  destStart: number
): { mail?: string; end: number } | undefined {
  // `handlers[name](./event)` is code, and a blank label would leave nothing.
  if (/[\w)\]]/.test(line[open - 1] ?? '') || !/[^\s![\]]/.test(line.slice(open, destStart - 2))) {
    return undefined
  }
  LOCAL_START.lastIndex = MAIL_START.lastIndex = PLAIN_DESTINATION.lastIndex = destStart
  const mail = MAIL_START.exec(line)?.[1]
  return (mail !== undefined || LOCAL_START.test(line)) && PLAIN_DESTINATION.test(line)
    ? { mail, end: PLAIN_DESTINATION.lastIndex }
    : undefined
}

/** CommonMark's `<...>` form. A malformed one stays text without blocking later links on the line. */
function matchAngleLinkDestination(line: string, destStart: number): LinkDestination | undefined {
  const urlStart = destStart + 1
  LINK_SCHEME.lastIndex = urlStart
  if (!LINK_SCHEME.test(line)) {
    return undefined
  }
  const hostStart = LINK_SCHEME.lastIndex
  let i = hostStart
  // Stopping at the next `<` keeps each angle scan disjoint from the others, so the line stays linear.
  while (i < line.length && line[i] !== '>') {
    if (line[i] === '<' || WHITESPACE.test(line[i]!)) {
      return undefined
    }
    i += line[i] === '\\' && i + 1 < line.length && !WHITESPACE.test(line[i + 1]!) ? 2 : 1
  }
  if (i >= line.length || i === hostStart) {
    return undefined
  }
  const url = line.slice(urlStart, i)
  LINK_CLOSE.lastIndex = i + 1
  if (LINK_CLOSE.test(line)) {
    return { url, end: LINK_CLOSE.lastIndex }
  }
  LINK_TITLE.lastIndex = i + 1
  return LINK_TITLE.test(line) ? { url, end: LINK_TITLE.lastIndex } : undefined
}

/** Maps each backtick run's start to its code span's end: the next run of the same length. */
export function codeSpanEnds(text: string): Map<number, number> {
  // Indexed up front so a run with no closer costs one step, not a rescan.
  const ends = new Map<number, number>()
  const nextRunByLength = new Map<number, number>()
  for (const run of [...text.matchAll(/`+/g)].toReversed()) {
    const length = run[0].length
    const next = nextRunByLength.get(length)
    if (next !== undefined) {
      ends.set(run.index, next + length)
    }
    // Why: an escaped first backtick leaves the rest of the run to open a shorter span one index later.
    const shorter = nextRunByLength.get(length - 1)
    if (shorter !== undefined) {
      ends.set(run.index + 1, shorter + length - 1)
    }
    nextRunByLength.set(length, run.index)
  }
  return ends
}
