import { createMarkdownFenceTracker } from '../../../../../../shared/markdown/markdown-fence-scanner'
import { extractFrontMatter } from '../../../../../../shared/markdown/markdown-front-matter'
import {
  dollarAmountWordScanner,
  isDollarAmount,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from '../../../../../../shared/markdown/markdown-math-rules'

const LIST_ITEM_START = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?:[ \t]|$)/
const ATX_HEADING_START = /^ {0,3}#{1,6}(?:[ \t]|$)/

function countRun(text: string, start: number, char: string): number {
  let end = start
  while (end < text.length && text[end] === char) {
    end += 1
  }
  return end - start
}

function stripBlockQuotePrefix(line: string): { quoteDepth: number; rest: string } {
  let cursor = 0
  let quoteDepth = 0
  while (cursor < line.length) {
    let spaces = 0
    while (cursor + spaces < line.length && line[cursor + spaces] === ' ' && spaces < 3) {
      spaces += 1
    }
    if (line[cursor + spaces] !== '>') {
      break
    }
    quoteDepth += 1
    cursor += spaces + 1
    if (line[cursor] === ' ') {
      cursor += 1
    }
  }
  return { quoteDepth, rest: cursor === 0 ? line : line.slice(cursor) }
}

function getFlowDisplayMathOpenerRun(line: string): number {
  let cursor = 0
  while (cursor < line.length && line[cursor] === ' ' && cursor < 3) {
    cursor += 1
  }
  if (line[cursor] !== '$') {
    return 0
  }
  const run = countRun(line, cursor, '$')
  if (run < 2) {
    return 0
  }
  // A flow math opening fence may carry a meta string, but never another `$` on the same line.
  return !line.includes('$', cursor + run) ? run : 0
}

function isFlowDisplayMathCloser(line: string, minRunLength: number): boolean {
  let cursor = 0
  while (cursor < line.length && line[cursor] === ' ' && cursor < 3) {
    cursor += 1
  }
  if (line[cursor] !== '$') {
    return false
  }
  const run = countRun(line, cursor, '$')
  if (run < minRunLength) {
    return false
  }
  for (let index = cursor + run; index < line.length; index += 1) {
    const char = line[index]
    if (char !== ' ' && char !== '\t') {
      return false
    }
  }
  return true
}

function isBlankLine(line: string): boolean {
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (char !== ' ' && char !== '\t') {
      return false
    }
  }
  return true
}

function findSingleDollarMathEnd(text: string, start: number): number {
  if (rejectsSingleDollarOpen(text[start + 1])) {
    return -1
  }
  const isPriceProse = dollarAmountWordScanner()
  let escaped = false
  for (let cursor = start + 1; cursor < text.length; cursor += 1) {
    const char = text[cursor]
    if (char === '$' && !escaped) {
      if (text[cursor + 1] === '$') {
        return -1
      }
      const latex = text.slice(start + 1, cursor)
      return rejectsSingleDollarClose(text[cursor - 1], text[cursor + 1]) || isDollarAmount(latex)
        ? -1
        : cursor
    }
    if (char === '`' || isPriceProse(char)) {
      return -1
    }
    escaped = !escaped && char === '\\'
  }
  return -1
}

type SuffixRunIndex = {
  scannedFrom: number
  lastPosByLength: Map<number, number>
}

function findInlineCodeSpanEnd(
  text: string,
  start: number,
  tickLength: number,
  index: SuffixRunIndex
): number {
  if (start >= index.scannedFrom && (index.lastPosByLength.get(tickLength) ?? -1) <= start) {
    return -1
  }
  const shouldRecord = start < index.scannedFrom
  let cursor = start + tickLength
  while (cursor < text.length) {
    const next = text.indexOf('`', cursor)
    if (next === -1) {
      break
    }
    const run = countRun(text, next, '`')
    if (run === tickLength) {
      return next + run
    }
    if (shouldRecord) {
      index.lastPosByLength.set(run, next)
    }
    cursor = next + run
  }
  if (shouldRecord) {
    index.scannedFrom = start
  }
  return -1
}

function findInlineMultiDollarMathEnd(
  text: string,
  start: number,
  runLength: number,
  index: SuffixRunIndex
): number {
  if (start >= index.scannedFrom && (index.lastPosByLength.get(runLength) ?? -1) <= start) {
    return -1
  }
  const shouldRecord = start < index.scannedFrom
  let cursor = start + runLength
  while (cursor < text.length) {
    const char = text[cursor]
    if (char === '\\' && cursor + 1 < text.length) {
      cursor += 2
      continue
    }
    if (char === '$') {
      const run = countRun(text, cursor, '$')
      if (run === runLength) {
        return cursor + run
      }
      if (shouldRecord && run >= 2) {
        index.lastPosByLength.set(run, cursor)
      }
      cursor += run
      continue
    }
    cursor += 1
  }
  if (shouldRecord) {
    index.scannedFrom = start
  }
  return -1
}

function countMathExpressionsInParagraph(
  text: string,
  currentCount: number,
  limit: number
): number {
  let count = currentCount
  let cursor = 0
  const tickIndex: SuffixRunIndex = {
    scannedFrom: Number.POSITIVE_INFINITY,
    lastPosByLength: new Map()
  }
  const dollarIndex: SuffixRunIndex = {
    scannedFrom: Number.POSITIVE_INFINITY,
    lastPosByLength: new Map()
  }

  while (cursor < text.length) {
    const char = text[cursor]
    if (char === '\\' && cursor + 1 < text.length) {
      cursor += 2
      continue
    }
    if (char === '`') {
      const tickLength = countRun(text, cursor, '`')
      const codeEnd = findInlineCodeSpanEnd(text, cursor, tickLength, tickIndex)
      cursor = codeEnd !== -1 ? codeEnd : cursor + tickLength
      continue
    }
    if (char === '$') {
      const run = countRun(text, cursor, '$')
      if (run >= 2) {
        const mathEnd = findInlineMultiDollarMathEnd(text, cursor, run, dollarIndex)
        if (mathEnd !== -1) {
          count += 1
          if (count > limit) {
            return count
          }
          cursor = mathEnd
          continue
        }
        cursor += run
        continue
      }
      const mathEnd = findSingleDollarMathEnd(text, cursor)
      if (mathEnd !== -1) {
        count += 1
        if (count > limit) {
          return count
        }
        cursor = mathEnd + 1
        continue
      }
      cursor += 1
      continue
    }
    cursor += 1
  }

  return count
}

/**
 * Counts `$...$` and `$$...$$` math expressions outside fenced/inline code and stops as soon as
 * `limit` is exceeded. Reuses the editor's currency rules so dollar amounts do not trip the guard,
 * and bounds suffix searches so unmatched delimiter runs stay linear-time.
 */
export function exceedsMarkdownMathExpressionLimit(
  markdownContent: string,
  limit: number
): boolean {
  if (limit < 0) {
    return true
  }
  if (!markdownContent.includes('$')) {
    return false
  }
  const frontMatter = extractFrontMatter(markdownContent)
  const content = frontMatter ? frontMatter.body : markdownContent
  if (!content.includes('$')) {
    return false
  }

  let fenceTracker = createMarkdownFenceTracker()
  let fenceQuoteDepth = 0
  let count = 0
  let inDisplayMath = false
  let displayMathRunLength = 0
  let displayMathQuoteDepth = 0
  let paragraphLines: string[] = []
  let paragraphQuoteDepth = -1
  let paragraphHasDollar = false
  let lineStart = 0

  const flushParagraph = (): boolean => {
    if (paragraphLines.length === 0) {
      return false
    }
    if (paragraphHasDollar) {
      const text = paragraphLines.length === 1 ? paragraphLines[0] : paragraphLines.join('\n')
      count = countMathExpressionsInParagraph(text, count, limit)
    }
    paragraphLines = []
    paragraphQuoteDepth = -1
    paragraphHasDollar = false
    return count > limit
  }

  while (lineStart <= content.length) {
    const newlineIndex = content.indexOf('\n', lineStart)
    const rawEnd = newlineIndex === -1 ? content.length : newlineIndex
    const lineEnd =
      rawEnd > lineStart && content.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd
    const rawLine = content.slice(lineStart, lineEnd)
    const { quoteDepth, rest } = stripBlockQuotePrefix(rawLine)

    if (inDisplayMath) {
      if (displayMathQuoteDepth > 0 && quoteDepth < displayMathQuoteDepth) {
        // Dropping below the opening blockquote depth closes the flow math block (no lazy continuation).
        inDisplayMath = false
        displayMathRunLength = 0
        displayMathQuoteDepth = 0
        count += 1
        if (count > limit) {
          return true
        }
        // Fall through to process this line outside display math.
      } else {
        if (isFlowDisplayMathCloser(rest, displayMathRunLength)) {
          inDisplayMath = false
          displayMathRunLength = 0
          displayMathQuoteDepth = 0
          count += 1
          if (count > limit) {
            return true
          }
        }
        if (newlineIndex === -1) {
          break
        }
        lineStart = newlineIndex + 1
        continue
      }
    }

    if (fenceTracker.insideFence && fenceQuoteDepth > 0 && quoteDepth < fenceQuoteDepth) {
      fenceTracker = createMarkdownFenceTracker()
      fenceQuoteDepth = 0
    }

    const wasInsideFence = fenceTracker.insideFence
    const isFenceLine = fenceTracker.consumeRange(rest, 0, rest.length)
    if (!wasInsideFence && fenceTracker.insideFence) {
      fenceQuoteDepth = quoteDepth
    } else if (wasInsideFence && !fenceTracker.insideFence) {
      fenceQuoteDepth = 0
    }

    if (wasInsideFence || isFenceLine) {
      if (flushParagraph()) {
        return true
      }
    } else if (isBlankLine(rest)) {
      if (flushParagraph()) {
        return true
      }
    } else {
      const flowMathRun = getFlowDisplayMathOpenerRun(rest)
      if (flowMathRun >= 2) {
        if (flushParagraph()) {
          return true
        }
        inDisplayMath = true
        displayMathRunLength = flowMathRun
        displayMathQuoteDepth = quoteDepth
      } else {
        if (
          paragraphLines.length > 0 &&
          (quoteDepth !== paragraphQuoteDepth ||
            LIST_ITEM_START.test(rest) ||
            ATX_HEADING_START.test(rest))
        ) {
          if (flushParagraph()) {
            return true
          }
        }
        if (paragraphLines.length === 0) {
          paragraphQuoteDepth = quoteDepth
        }
        paragraphLines.push(rest)
        if (!paragraphHasDollar && rest.includes('$')) {
          paragraphHasDollar = true
        }
      }
    }

    if (newlineIndex === -1) {
      break
    }
    lineStart = newlineIndex + 1
  }

  if (inDisplayMath) {
    count += 1
    if (count > limit) {
      return true
    }
  }
  return flushParagraph()
}
