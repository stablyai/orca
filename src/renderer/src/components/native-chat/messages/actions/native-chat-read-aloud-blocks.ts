/** Markdown block scanning shared by the Read Aloud text cleanup: fences, quotes, block boundaries. */

/** Split leading Markdown blockquote markers (`> `) off a line, counting how many there were. */
export function splitQuotePrefix(line: string): { depth: number; content: string } {
  let depth = 0
  let content = line
  for (;;) {
    const match = /^ {0,3}> ?/.exec(content)
    if (!match) {
      return { depth, content }
    }
    depth += 1
    content = content.slice(match[0].length)
  }
}

/** A closing fence: same character, at least the opening length, then only spaces or tabs. */
export function isClosingFence(content: string, fenceChar: string, fenceLength: number): boolean {
  let index = 0
  while (index < 3 && content[index] === ' ') {
    index += 1
  }
  let run = 0
  while (content[index + run] === fenceChar) {
    run += 1
  }
  if (run < fenceLength) {
    return false
  }
  for (let rest = index + run; rest < content.length; rest += 1) {
    const char = content[rest]
    if (char !== ' ' && char !== '\t') {
      return false
    }
  }
  return true
}

/**
 * An opening fence line (quote prefix already removed), optionally inside a list item. Linear
 * character scan (no regex) so long backtick runs cannot backtrack.
 */
export function openingFence(
  content: string
): { char: string; length: number; listIndent: number } | null {
  let rest = content
  let listIndent = -1
  const marker = /^ *(?:[-*+]|\d{1,9}[.)]) +/.exec(content)
  if (marker) {
    rest = content.slice(marker[0].length)
    listIndent = marker[0].length
  }
  let index = 0
  while (index < 3 && rest[index] === ' ') {
    index += 1
  }
  const fenceChar = rest[index]
  if (fenceChar !== '`' && fenceChar !== '~') {
    return null
  }
  let runEnd = index
  while (rest[runEnd] === fenceChar) {
    runEnd += 1
  }
  const length = runEnd - index
  if (length < 3) {
    return null
  }
  // A backtick fence cannot carry a backtick in its info string (that line is inline code).
  if (fenceChar === '`' && rest.includes('`', runEnd)) {
    return null
  }
  return { char: fenceChar, length, listIndent }
}

/** Backtick runs in order, with the per-length candidate lists used for pairing. */
export type BacktickRuns = {
  runs: { start: number; length: number }[]
  byLength: Map<number, number[]>
}

export function collectBacktickRuns(text: string): BacktickRuns {
  const runs: { start: number; length: number }[] = []
  const byLength = new Map<number, number[]>()
  for (let index = 0; index < text.length;) {
    if (text[index] !== '`') {
      index += 1
      continue
    }
    const start = index
    while (index < text.length && text[index] === '`') {
      index += 1
    }
    const runIndex = runs.length
    runs.push({ start, length: index - start })
    const list = byLength.get(index - start)
    if (list) {
      list.push(runIndex)
    } else {
      byLength.set(index - start, [runIndex])
    }
  }
  return { runs, byLength }
}

/** Lines that end a Markdown paragraph: blank, fence, heading, quote, list item or rule. */
export function isBlockBoundaryLine(line: string): boolean {
  if (line.trim() === '') {
    return true
  }
  const { content } = splitQuotePrefix(line)
  if (openingFence(content) !== null) {
    return true
  }
  if (/^ {0,3}(?:#{1,6}(?:\s|$)|>|[-*+](?:\s|$)|(?:-{3,}|\*{3,}|_{3,})[ \t]*$)/.test(content)) {
    return true
  }
  // An ordered list can interrupt a paragraph only when it starts at 1; `2.` on a following line
  // is paragraph continuation text, not a new block.
  const ordered = /^ {0,3}(\d{1,9})[.)](?:\s|$)/.exec(content)
  return ordered !== null && /^0*1$/.test(ordered[1])
}

/** For each position, the start of the next block-boundary line at or after it (or text length). */
export function nextBlockBoundary(text: string): Int32Array {
  const isBoundary = new Uint8Array(text.length)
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
    if (isBlockBoundaryLine(line)) {
      isBoundary[start] = 1
    }
    if (end >= text.length) {
      break
    }
    start = end + 1
  }
  const nextBoundary = new Int32Array(text.length + 1).fill(text.length)
  let next = text.length
  for (let index = text.length - 1; index >= 0; index -= 1) {
    if (isBoundary[index] === 1) {
      next = index
    }
    nextBoundary[index] = next
  }
  return nextBoundary
}

/** ASCII punctuation that a backslash escapes outside code spans. */

/** End index (past `>`) of a complete HTML open or close tag starting at `<`, otherwise -1. */
export function htmlTagEnd(text: string, index: number, end: number): number {
  const after = text[index + 1]
  const startsTag =
    (after !== undefined && /[A-Za-z]/.test(after)) ||
    (after === '/' && index + 2 < end && /[A-Za-z]/.test(text[index + 2]))
  if (!startsTag) {
    return -1
  }
  let tagEnd = index + 1
  while (tagEnd < end && text[tagEnd] !== '>' && text[tagEnd] !== '<' && text[tagEnd] !== '\n') {
    tagEnd += 1
  }
  return tagEnd < end && text[tagEnd] === '>' ? tagEnd + 1 : -1
}
