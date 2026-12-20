export const MARKDOWN_REWRAP_COLUMN = 80

export type MarkdownRewrapEdit = {
  /** Zero-based, inclusive. */
  startLine: number
  endLine: number
  lines: string[]
}

type ProseLine = { quote: string; indent: string; marker: string; text: string }

const LIST_MARKER = /^(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/
// Code fences and $$ math blocks: nothing between an opening and closing line is prose.
const FENCE = /^(?:`{3,}|~{3,}|\$\$[ \t]*$)/
const BULLET = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/
const TABLE_DELIMITER = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/
const ENDS_WITH_ESCAPING_BACKSLASH = /(?:^|[^\\])(?:\\\\)*\\$/
// Headings, tables, rules, setext underlines, HTML and definitions keep their own line structure.
const STRUCTURAL =
  /^(?:#{1,6}(?:[ \t]|$)|\||<|\[[^\]]+\]:|(?:[-*_][ \t]*){3,}$|=+[ \t]*$|-+[ \t]*$)/
// A word that would start a heading, quote, list, rule, fence, table or HTML block if it began a line.
const UNSAFE_LINE_START = /^(?:#{1,6}$|>|[-+*]$|\d{1,9}[.)]$|[-_*=]+$|\$\$$|`{3,}|~{3,}|<|\|)/

function splitQuote(line: string): { quote: string; rest: string } {
  const quote = /^(?: {0,3}>[ \t]?)*/.exec(line)?.[0] ?? ''
  return { quote, rest: line.slice(quote.length) }
}

function readProseLine(line: string): ProseLine | null {
  const { quote, rest } = splitQuote(line)
  const indent = /^[ \t]*/.exec(rest)?.[0] ?? ''
  const content = rest.slice(indent.length)
  if (content === '' || FENCE.test(content)) {
    return null
  }
  const marker = LIST_MARKER.exec(content)?.[0] ?? ''
  const tableDelimiter = content.includes('|') && TABLE_DELIMITER.test(content)
  if (!marker && (STRUCTURAL.test(content) || tableDelimiter)) {
    return null
  }
  return { quote, indent, marker, text: content.slice(marker.length) }
}

function isInsideFenceOrFrontMatter(lines: readonly string[], lineIndex: number): boolean {
  let fence: string | null = null
  const frontMatter = lines[0]?.trimEnd() === '---'
  let inFrontMatter = frontMatter
  for (let index = 0; index <= lineIndex; index += 1) {
    const content = splitQuote(lines[index]).rest.trimStart()
    if (inFrontMatter) {
      if (index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(lines[index])) {
        inFrontMatter = false
        if (index === lineIndex) {
          return true
        }
      }
      continue
    }
    const opened = FENCE.exec(content)?.[0]
    if (fence) {
      if (opened && opened[0] === fence[0] && opened.length >= fence.length) {
        fence = null
        if (index === lineIndex) {
          return true
        }
      }
    } else if (opened) {
      fence = opened
    }
  }
  return inFrontMatter || fence !== null
}

// Why: four spaces of indent mean code unless a list item above owns the line.
function isIndentedCode(lines: readonly string[], lineIndex: number, line: ProseLine): boolean {
  if (line.marker || line.indent.replaceAll('\t', '    ').length < 4) {
    return false
  }
  for (let index = lineIndex - 1; index >= 0; index -= 1) {
    const { rest } = splitQuote(lines[index])
    const indent = /^[ \t]*/.exec(rest)?.[0] ?? ''
    const content = rest.slice(indent.length)
    if (content !== '' && indent.length < line.indent.length) {
      return !LIST_MARKER.test(content)
    }
  }
  return true
}

function wrapWords(
  words: string[],
  firstPrefix: string,
  restPrefix: string,
  column: number
): string[] {
  const out: string[] = []
  let current = firstPrefix
  let previous: string | null = null
  for (const word of words) {
    const fits = current.length + 1 + word.length <= column
    // A backslash left at the end of a line would turn the wrap into a forced line break.
    const mayBreak =
      previous !== null &&
      !UNSAFE_LINE_START.test(word) &&
      !ENDS_WITH_ESCAPING_BACKSLASH.test(previous)
    if (!fits && mayBreak) {
      out.push(current)
      current = restPrefix + word
    } else {
      current += previous === null ? word : ` ${word}`
    }
    previous = word
  }
  out.push(current)
  return out
}

/** Refills the Markdown paragraph that holds `lineIndex`, or returns null when there is nothing safe to change. */
export function rewrapMarkdownParagraphAt(
  lines: readonly string[],
  lineIndex: number,
  column: number = MARKDOWN_REWRAP_COLUMN
): MarkdownRewrapEdit | null {
  const here = lines[lineIndex] === undefined ? null : readProseLine(lines[lineIndex])
  if (!here || isInsideFenceOrFrontMatter(lines, lineIndex)) {
    return null
  }
  const sameBlock = (line: ProseLine | null): line is ProseLine =>
    line !== null && line.quote.trimEnd() === here.quote.trimEnd()
  let startLine = lineIndex
  while (startLine > 0 && !readProseLine(lines[startLine])?.marker) {
    const above = readProseLine(lines[startLine - 1])
    if (!sameBlock(above)) {
      break
    }
    startLine -= 1
  }
  let endLine = lineIndex
  while (endLine + 1 < lines.length) {
    const below = readProseLine(lines[endLine + 1])
    if (!sameBlock(below) || below.marker) {
      break
    }
    endLine += 1
  }
  const first = readProseLine(lines[startLine])
  const above = startLine > 0 ? splitQuote(lines[startLine - 1]).rest.trim() : ''
  const below = splitQuote(lines[endLine + 1] ?? '').rest.trim()
  // A line of = or - right below makes a setext heading; a delimiter row or an HTML tag next to it makes a table or HTML block.
  const ownedByNeighbour =
    /^(?:=+|-+)$/.test(below) ||
    (below.includes('|') && TABLE_DELIMITER.test(below)) ||
    (above.includes('|') && TABLE_DELIMITER.test(above)) ||
    above.startsWith('<')
  if (!first || ownedByNeighbour || isIndentedCode(lines, startLine, first)) {
    return null
  }
  const firstPrefix = first.quote + first.indent + first.marker
  const second = startLine < endLine ? readProseLine(lines[startLine + 1]) : null
  const restPrefix = second
    ? second.quote + second.indent
    : first.quote + first.indent + ' '.repeat(BULLET.exec(first.marker)?.[0].length ?? 0)
  const out: string[] = []
  let words: string[] = []
  let prefix = firstPrefix
  for (let index = startLine; index <= endLine; index += 1) {
    const text = index === startLine ? first.text : (readProseLine(lines[index])?.text ?? '')
    const backslashBreak = ENDS_WITH_ESCAPING_BACKSLASH.test(text) ? '\\' : ''
    const hardBreak = index < endLine ? (/ {2,}$/.exec(text)?.[0] ?? backslashBreak) : ''
    const body = hardBreak ? text.slice(0, -hardBreak.length) : text
    words.push(...body.split(/[ \t]+/).filter(Boolean))
    if (hardBreak || index === endLine) {
      const wrapped = wrapWords(words, prefix, restPrefix, column)
      const trailing = index === endLine ? (/[ \t]+$/.exec(text)?.[0] ?? '') : hardBreak
      wrapped[wrapped.length - 1] += trailing
      out.push(...wrapped)
      words = []
      prefix = restPrefix
    }
  }
  const unchanged =
    out.length === endLine - startLine + 1 && out.every((line, i) => line === lines[startLine + i])
  return unchanged ? null : { startLine, endLine, lines: out }
}

/** One edit for every paragraph that touches the given lines, last paragraph first so earlier ranges stay valid. */
export function rewrapMarkdownParagraphsInRange(
  lines: readonly string[],
  fromLine: number,
  toLine: number,
  column: number = MARKDOWN_REWRAP_COLUMN
): MarkdownRewrapEdit[] {
  const edits: MarkdownRewrapEdit[] = []
  let index = Math.max(0, fromLine)
  while (index <= Math.min(toLine, lines.length - 1)) {
    const edit = rewrapMarkdownParagraphAt(lines, index, column)
    if (edit) {
      edits.unshift(edit)
      index = edit.endLine + 1
    } else {
      index += 1
    }
  }
  return edits
}
