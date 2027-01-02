/** Precomputed linear-time lookup tables for scanning Markdown link destinations in Read Aloud text. */

/** Pair every unescaped `[` with its nested `]` in one stack pass; unmatched openers stay -1. */
export function matchBrackets(text: string): Int32Array {
  const matches = new Int32Array(text.length).fill(-1)
  const openers: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '[') {
      openers.push(index)
    } else if (char === ']' && openers.length > 0) {
      const open = openers.pop() as number
      matches[open] = index
    }
  }
  return matches
}

/** Pair every unescaped `(` with its nested `)` in one stack pass; unmatched openers stay -1. */
export function matchParens(text: string): Int32Array {
  const matches = new Int32Array(text.length).fill(-1)
  const openers: number[] = []
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '(') {
      openers.push(index)
    } else if (char === ')' && openers.length > 0) {
      const open = openers.pop() as number
      matches[open] = index
    }
  }
  return matches
}

/** ASCII punctuation that a backslash escapes outside code spans. */
const ESCAPABLE_PUNCTUATION = /[!-/:-@[-`{-~]/

/**
 * Marks characters escaped by a preceding backslash (the backslash itself is skipped too). Only
 * ASCII punctuation can be escaped: a backslash before a space or letter is a literal backslash,
 * so `![plot](some\ image)` stays literal markup instead of hiding the space.
 */
function escapeMask(text: string): Uint8Array {
  const escaped = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index += 1) {
    if (
      text[index] === '\\' &&
      index + 1 < text.length &&
      ESCAPABLE_PUNCTUATION.test(text[index + 1])
    ) {
      escaped[index + 1] = 1
      index += 1
    }
  }
  return escaped
}

/**
 * For each position, the nearest unescaped space, tab or newline at or after it (or text length).
 * Destination scans jump to a break instead of walking the destination again for every candidate.
 */
function nextBreakIndex(text: string, escaped: Uint8Array): Int32Array {
  const nextBreak = new Int32Array(text.length + 1).fill(text.length)
  let next = text.length
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const char = text[index]
    if (escaped[index] === 0 && (char === ' ' || char === '\t' || char === '\n')) {
      next = index
    }
    nextBreak[index] = next
  }
  return nextBreak
}

/**
 * For each position, the index of the unescaped `>` that closes an angle-bracket destination
 * starting there, or -1 when a `<`, newline or the end comes first. Lets `<...>` destinations be
 * skipped in O(1) instead of rescanning on every nested candidate.
 */
function angleCloseIndex(text: string, escaped: Uint8Array): Int32Array {
  const close = new Int32Array(text.length + 1).fill(-1)
  for (let index = text.length - 1; index >= 0; index -= 1) {
    const char = text[index]
    if (escaped[index] === 1) {
      close[index] = close[index + 1]
    } else if (char === '<' || char === '\n') {
      close[index] = -1
    } else if (char === '>') {
      close[index] = index
    } else {
      close[index] = close[index + 1]
    }
  }
  return close
}

/**
 * For each position, whether the whitespace-delimited token starting there is a valid bare link
 * destination: parentheses balanced and never closing below zero (escaped parens ignored). Lets the
 * unbounded fallback reject `[x](a(b "title")` in O(1) instead of rescanning the destination.
 */
function bareDestinationValidity(
  text: string,
  escaped: Uint8Array,
  nextBreak: Int32Array
): Uint8Array {
  const length = text.length
  const valid = new Uint8Array(length + 1)
  let start = 0
  while (start < length) {
    if (nextBreak[start] === start) {
      start += 1
      continue
    }
    const end = nextBreak[start]
    let depth = 0
    let maxAfter = 0
    for (let index = end - 1; index >= start; index -= 1) {
      if (escaped[index] === 0) {
        const current = text[index]
        if (current === '(') {
          depth += 1
        } else if (current === ')') {
          depth -= 1
        }
      }
      if (depth === 0 && maxAfter <= 0) {
        valid[index] = 1
      }
      if (depth > maxAfter) {
        maxAfter = depth
      }
    }
    start = end
  }
  return valid
}

/**
 * Skips spaces, tabs and at most one newline (never a blank line) starting at `index`, bounded by
 * `end`. Returns the stop index (capped at `end`) or -1 when a blank line fails the skip first.
 */
function skipLinkWhitespace(index: number, end: number, wsSkip: Int32Array): number {
  if (index >= end) {
    return index
  }
  const skip = wsSkip[index]
  if (skip < 0) {
    return -skip - 1 < end ? -1 : end
  }
  return skip < end ? skip : end
}

/** Reverse table: nearest position at or after each index that is an unescaped `target` or -1. */
function nextUnescapedCharIndex(text: string, escaped: Uint8Array, target: string): Int32Array {
  const next = new Int32Array(text.length + 1).fill(-1)
  for (let index = text.length - 1; index >= 0; index -= 1) {
    next[index] = escaped[index] === 0 && text[index] === target ? index : next[index + 1]
  }
  return next
}

/** Reverse table: closing `)` of a `(title)` opened before each index, stopping at a nested `(`. */
function parenTitleCloseIndex(text: string, escaped: Uint8Array): Int32Array {
  const close = new Int32Array(text.length + 1).fill(-1)
  for (let index = text.length - 1; index >= 0; index -= 1) {
    if (escaped[index] === 1) {
      close[index] = close[index + 1]
    } else if (text[index] === '(') {
      close[index] = -1
    } else if (text[index] === ')') {
      close[index] = index
    } else {
      close[index] = close[index + 1]
    }
  }
  return close
}

/**
 * Reverse table: nearest position at or after each index of the second newline of a blank line
 * (`\n`, only unescaped spaces/tabs, unescaped `\n`), or text length. Titles may not cross it.
 */
function nextBlankLineIndex(text: string, escaped: Uint8Array): Int32Array {
  const length = text.length
  const blankAt = new Uint8Array(length)
  for (let index = 0; index < length; index += 1) {
    if (text[index] !== '\n' || escaped[index] === 1) {
      continue
    }
    let probe = index + 1
    while (
      probe < length &&
      escaped[probe] === 0 &&
      (text[probe] === ' ' || text[probe] === '\t')
    ) {
      probe += 1
    }
    if (probe < length && text[probe] === '\n' && escaped[probe] === 0) {
      blankAt[probe] = 1
    }
  }
  const next = new Int32Array(length + 1).fill(length)
  let nearest = length
  for (let index = length - 1; index >= 0; index -= 1) {
    if (blankAt[index] === 1) {
      nearest = index
    }
    next[index] = nearest
  }
  return next
}

/**
 * Reverse table for whitespace runs: from each index, where skipping spaces/tabs and at most one
 * newline stops, or `-(position + 1)` of the second newline that fails the skip.
 */
function whitespaceSkipIndex(text: string): Int32Array {
  const length = text.length
  const skip0 = new Int32Array(length + 1)
  const skip1 = new Int32Array(length + 1)
  skip0[length] = length
  skip1[length] = length
  for (let index = length - 1; index >= 0; index -= 1) {
    const char = text[index]
    if (char === ' ' || char === '\t') {
      skip0[index] = skip0[index + 1]
      skip1[index] = skip1[index + 1]
    } else if (char === '\n') {
      skip0[index] = skip1[index + 1]
      skip1[index] = -(index + 1)
    } else {
      skip0[index] = index
      skip1[index] = index
    }
  }
  return skip0
}

export type LinkScanTables = {
  nextBreak: Int32Array
  angleClose: Int32Array
  bareDestinations: Uint8Array
  wsSkip: Int32Array
  nextDoubleQuote: Int32Array
  nextSingleQuote: Int32Array
  parenTitleClose: Int32Array
  nextBlankLine: Int32Array
}

/** All O(n) lookup tables shared by every link/image candidate in one cleanup pass. */
export function buildLinkScanTables(text: string): LinkScanTables {
  const escaped = escapeMask(text)
  const nextBreak = nextBreakIndex(text, escaped)
  return {
    nextBreak,
    angleClose: angleCloseIndex(text, escaped),
    bareDestinations: bareDestinationValidity(text, escaped, nextBreak),
    wsSkip: whitespaceSkipIndex(text),
    nextDoubleQuote: nextUnescapedCharIndex(text, escaped, '"'),
    nextSingleQuote: nextUnescapedCharIndex(text, escaped, "'"),
    parenTitleClose: parenTitleCloseIndex(text, escaped),
    nextBlankLine: nextBlankLineIndex(text, escaped)
  }
}

/**
 * Matching `)` for the `(` at `openIndex`: `<...>` or balanced-paren destination, then optional
 * whitespace and an optional `"title"` / `'title'` / `(title)` (titles may wrap onto the next
 * line, but never cross a blank line). Scans only up to `end` (the active range). With
 * `parenBounded`, `end` is the `)` that balances this `(` under plain parenthesis nesting; without
 * it (unbalanced parens in titles or angle destinations) a bare destination can only end at
 * whitespace. Every boundary comes from precomputed tables, so a candidate (destination,
 * whitespace, title and its closing quote) is resolved in O(1) and nested malformed candidates
 * cannot rescan the same text. Returns -1 when the link is not closed.
 */
export function findClosingParen(
  text: string,
  openIndex: number,
  end: number,
  tables: LinkScanTables,
  parenBounded: boolean,
  rejectRange?: (start: number, end: number) => boolean
): number {
  // CommonMark allows one line ending (never a blank line) between `(` and the destination.
  let index = skipLinkWhitespace(openIndex + 1, end, tables.wsSkip)
  if (index === -1) {
    return -1
  }
  if (index < end && text[index] === ')') {
    return index
  }
  const destinationStart = index
  if (text[index] === '<') {
    const close = tables.angleClose[index + 1]
    if (close === -1 || close >= end) {
      return -1
    }
    index = close + 1
    if (rejectRange?.(destinationStart, index) === true) {
      return -1
    }
  } else if (!parenBounded) {
    // No balanced `)` closes this bare destination; only a title form can follow, and a title
    // must start with whitespace. The destination itself still has to be balanced.
    const tokenEnd = tables.nextBreak[index]
    if (tokenEnd >= end || tables.bareDestinations[index] !== 1) {
      return -1
    }
    if (rejectRange?.(destinationStart, tokenEnd) === true) {
      return -1
    }
    index = tokenEnd
  } else {
    // Balanced bare destination: it ends either at the first unescaped break or at the balancing
    // `)` (the last character of the range), because a `)` at depth zero earlier than that would
    // itself be the match in `parens`.
    const tokenEnd = tables.nextBreak[index]
    if (tokenEnd >= end) {
      return rejectRange?.(destinationStart, end - 1) === true ? -1 : end - 1
    }
    if (rejectRange?.(destinationStart, tokenEnd) === true) {
      return -1
    }
    index = tokenEnd
  }
  // Whitespace after the destination: at most one line break, never a blank line.
  const destinationEnd = index
  index = skipLinkWhitespace(index, end, tables.wsSkip)
  if (index === -1) {
    return -1
  }
  if (text[index] === ')') {
    return index
  }
  // A title must be separated from the destination by whitespace: `(<url>"title")` is literal.
  if (index === destinationEnd) {
    return -1
  }
  const quote = text[index]
  if (quote !== '"' && quote !== "'" && quote !== '(') {
    return -1
  }
  index += 1
  const close =
    quote === '"'
      ? tables.nextDoubleQuote[index]
      : quote === "'"
        ? tables.nextSingleQuote[index]
        : tables.parenTitleClose[index]
  if (close === -1 || close >= end || close >= tables.nextBlankLine[index]) {
    return -1
  }
  index = close + 1
  index = skipLinkWhitespace(index, end, tables.wsSkip)
  if (index === -1) {
    return -1
  }
  return index < end && text[index] === ')' ? index : -1
}
