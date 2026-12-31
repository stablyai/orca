/** Link reference definitions: label normalization, line parsing and block-start rules. */

import { isBlockBoundaryLine, splitQuotePrefix } from './native-chat-read-aloud-blocks'

/**
 * Whether a line closes the block before it so a definition may start next. A list item marker
 * does not: the item's paragraph can continue lazily on the following unindented line.
 */
function endsPreviousBlock(line: string): boolean {
  if (!isBlockBoundaryLine(line)) {
    return false
  }
  const { content } = splitQuotePrefix(line)
  return !/^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(content)
}

/** Case-insensitive, whitespace-collapsed form of a reference label, as CommonMark compares them. */
export function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** CommonMark link labels hold at most 999 characters; longer ones never define or use a reference. */
export const MAX_REFERENCE_LABEL_LENGTH = 999

/** ASCII punctuation that a backslash escapes inside destinations and titles. */
const ESCAPABLE_PUNCTUATION = /[!-/:-@[-`{-~]/

/**
 * Parse one line as `[label]: destination` with an optional `"title"` / `'title'` / `(title)`.
 * Returns the normalized label when the line is a complete, valid definition, otherwise null:
 * `[important]: this is a sentence` is not a definition because `this is a sentence` is neither a
 * destination nor a destination plus title.
 */
function parseDefinitionLine(
  line: string,
  rejectDestination?: (destination: string) => boolean
): string | null {
  let index = 0
  while (index < 3 && (line[index] === ' ' || line[index] === '\t')) {
    index += 1
  }
  if (line[index] !== '[') {
    return null
  }
  const labelStart = index + 1
  index += 1
  // An unescaped `[` inside the label is not a label (`[a[b]: url` stays literal text).
  while (index < line.length && line[index] !== ']') {
    if (line[index] === '[') {
      return null
    }
    if (line[index] === '\\' && index + 1 < line.length) {
      index += 1
    }
    index += 1
  }
  if (line[index] !== ']' || line[index + 1] !== ':') {
    return null
  }
  const rawLabel = line.slice(labelStart, index)
  if (rawLabel.length === 0 || rawLabel.length > MAX_REFERENCE_LABEL_LENGTH) {
    return null
  }
  const label = normalizeReferenceLabel(rawLabel)
  if (label.length === 0) {
    return null
  }
  index += 2
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) {
    index += 1
  }
  if (index >= line.length) {
    return null
  }
  if (line[index] === '<') {
    index += 1
    let closed = false
    while (index < line.length) {
      const char = line[index]
      if (char === '>') {
        closed = true
        index += 1
        break
      }
      if (char === '<') {
        return null
      }
      if (char === '\\' && index + 1 < line.length && ESCAPABLE_PUNCTUATION.test(line[index + 1])) {
        index += 1
      }
      index += 1
    }
    if (!closed) {
      return null
    }
  } else {
    const start = index
    let depth = 0
    while (index < line.length && line[index] !== ' ' && line[index] !== '\t') {
      const char = line[index]
      if (char === '\\' && index + 1 < line.length && ESCAPABLE_PUNCTUATION.test(line[index + 1])) {
        index += 2
        continue
      }
      if (char === '(') {
        depth += 1
      } else if (char === ')') {
        depth -= 1
        if (depth < 0) {
          return null
        }
      }
      index += 1
    }
    if (index === start || depth !== 0) {
      return null
    }
    // A bare destination is checked before stashed code is restored: a code span that held
    // whitespace cannot be a destination (`[warning]: `this is prose`` is prose, not a definition).
    if (rejectDestination?.(line.slice(start, index))) {
      return null
    }
  }
  const destinationEnd = index
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) {
    index += 1
  }
  if (index >= line.length) {
    return label
  }
  // What follows the destination must be an optional title, separated by whitespace.
  if (index === destinationEnd) {
    return null
  }
  const opener = line[index]
  const closer = opener === '"' ? '"' : opener === "'" ? "'" : opener === '(' ? ')' : ''
  if (closer === '') {
    return null
  }
  index += 1
  let closed = false
  while (index < line.length) {
    const char = line[index]
    if (char === closer) {
      closed = true
      index += 1
      break
    }
    if (closer === ')' && char === '(') {
      return null
    }
    if (char === '\\' && index + 1 < line.length && ESCAPABLE_PUNCTUATION.test(line[index + 1])) {
      index += 1
    }
    index += 1
  }
  if (!closed) {
    return null
  }
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) {
    index += 1
  }
  return index >= line.length ? label : null
}

/**
 * Reference definitions found on their own lines: normalized labels for link resolution plus the
 * source line ranges to blank out. One parse feeds both, so a line the parser rejects stays
 * literal text everywhere instead of being half-recognized.
 */
export function parseReferenceDefinitions(
  text: string,
  rejectDestination?: (destination: string) => boolean
): {
  labels: Set<string>
  lines: [number, number][]
} {
  const records: { start: number; end: number; text: string }[] = []
  let start = 0
  for (;;) {
    let end = text.indexOf('\n', start)
    if (end === -1) {
      end = text.length
    }
    let line = text.slice(start, end)
    if (line.endsWith('\r')) {
      line = line.slice(0, -1)
    }
    records.push({ start, end, text: line })
    if (end >= text.length) {
      break
    }
    start = end + 1
  }
  const labels = new Set<string>()
  const lines: [number, number][] = []
  let previousLine: string | null = null
  let previousWasDefinition = false
  let index = 0
  while (index < records.length) {
    const record = records[index]
    // CommonMark definitions cannot interrupt a paragraph: only the start of the text, a block
    // boundary line or another definition may precede one. `Before\n[w]: x` stays prose.
    const canStartBlock =
      previousLine === null || previousWasDefinition || endsPreviousBlock(previousLine)
    let label = canStartBlock ? parseDefinitionLine(record.text, rejectDestination) : null
    let consumed = index
    if (canStartBlock && label === null && record.text.trim() !== '') {
      // The destination may sit on the next line: `[label]:\n  image.png`.
      const next = records[index + 1]
      if (next !== undefined && next.text.trim() !== '' && !isBlockBoundaryLine(next.text)) {
        const joined = parseDefinitionLine(`${record.text} ${next.text.trim()}`, rejectDestination)
        if (joined !== null) {
          label = joined
          consumed = index + 1
        }
      }
    } else if (label !== null) {
      // A title may sit on the next line: `[label]: image.png\n  "A plot"`.
      const next = records[index + 1]
      const trimmed = next === undefined ? '' : next.text.trim()
      if (next !== undefined && /^["'(]/.test(trimmed) && !isBlockBoundaryLine(next.text)) {
        const joined = parseDefinitionLine(`${record.text} ${trimmed}`, rejectDestination)
        if (joined === label) {
          consumed = index + 1
        }
      }
    }
    if (label !== null) {
      labels.add(label)
      lines.push([record.start, records[consumed].end])
    }
    previousWasDefinition = label !== null
    previousLine = records[consumed].text
    index = consumed + 1
  }
  return { labels, lines }
}
