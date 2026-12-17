import { createMarkdownFenceTracker } from '../../../../../../shared/markdown/markdown-fence-scanner'
import { extractFrontMatter } from '../../../../../../shared/markdown/markdown-front-matter'
import {
  dollarAmountWordScanner,
  isDollarAmount,
  rejectsSingleDollarClose,
  rejectsSingleDollarOpen
} from '../../../../../../shared/markdown/markdown-math-rules'

function countRun(line: string, start: number, char: string): number {
  let end = start
  while (end < line.length && line[end] === char) {
    end += 1
  }
  return end - start
}

function findInlineCodeSpanEnd(line: string, start: number, tickLength: number): number {
  let cursor = start + tickLength
  while (cursor < line.length) {
    const next = line.indexOf('`', cursor)
    if (next === -1) {
      return -1
    }
    const run = countRun(line, next, '`')
    if (run === tickLength) {
      return next + run
    }
    cursor = next + run
  }
  return -1
}

function findInlineDisplayMathEnd(line: string, start: number, runLength: number): number {
  let cursor = start + runLength
  while (cursor < line.length) {
    const char = line[cursor]
    if (char === '\\' && cursor + 1 < line.length) {
      cursor += 2
      continue
    }
    if (char === '$') {
      const run = countRun(line, cursor, '$')
      if (run >= runLength) {
        return cursor + run
      }
      cursor += run
      continue
    }
    cursor += 1
  }
  return -1
}

function isLeadingBlockMathOpener(line: string, start: number): boolean {
  let spaces = 0
  for (let index = 0; index < start; index += 1) {
    if (line[index] !== ' ') {
      return false
    }
    spaces += 1
    if (spaces > 3) {
      return false
    }
  }
  return true
}

function findSingleDollarMathEnd(line: string, start: number): number {
  if (rejectsSingleDollarOpen(line[start + 1])) {
    return -1
  }
  const isPriceProse = dollarAmountWordScanner()
  let escaped = false
  for (let cursor = start + 1; cursor < line.length; cursor += 1) {
    const char = line[cursor]
    if (char === '$' && !escaped) {
      if (line[cursor + 1] === '$') {
        return -1
      }
      const latex = line.slice(start + 1, cursor)
      return rejectsSingleDollarClose(line[cursor - 1], line[cursor + 1]) || isDollarAmount(latex)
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

/**
 * Counts `$...$` and `$$...$$` math expressions outside fenced/inline code and stops as soon as
 * `limit` is exceeded. Reuses the editor's currency rules so dollar amounts do not trip the guard.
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

  const fenceTracker = createMarkdownFenceTracker()
  let count = 0
  let inDisplayMath = false
  let displayMathRunLength = 0
  let lineStart = 0

  while (lineStart <= content.length) {
    const newlineIndex = content.indexOf('\n', lineStart)
    const rawEnd = newlineIndex === -1 ? content.length : newlineIndex
    const lineEnd =
      rawEnd > lineStart && content.charCodeAt(rawEnd - 1) === 13 ? rawEnd - 1 : rawEnd
    const wasInsideFence = fenceTracker.insideFence
    const isFenceLine = !inDisplayMath && fenceTracker.consumeRange(content, lineStart, lineEnd)

    if (!wasInsideFence && !isFenceLine && lineEnd > lineStart) {
      const line = content.slice(lineStart, lineEnd)
      if (line.includes('$')) {
        let cursor = 0
        let unclosedTickLengths: Set<number> | null = null
        while (cursor < line.length) {
          const char = line[cursor]
          if (inDisplayMath) {
            if (char === '\\' && cursor + 1 < line.length) {
              cursor += 2
              continue
            }
            if (char === '$') {
              const run = countRun(line, cursor, '$')
              if (run >= displayMathRunLength) {
                inDisplayMath = false
                displayMathRunLength = 0
                count += 1
                if (count > limit) {
                  return true
                }
              }
              cursor += run
              continue
            }
            cursor += 1
            continue
          }

          if (char === '`') {
            const tickLength = countRun(line, cursor, '`')
            if (!unclosedTickLengths?.has(tickLength)) {
              const codeEnd = findInlineCodeSpanEnd(line, cursor, tickLength)
              if (codeEnd !== -1) {
                cursor = codeEnd
                continue
              }
              unclosedTickLengths ??= new Set()
              unclosedTickLengths.add(tickLength)
            }
            cursor += tickLength
            continue
          }
          if (char === '\\' && cursor + 1 < line.length) {
            cursor += 2
            continue
          }
          if (char === '$') {
            const run = countRun(line, cursor, '$')
            if (run >= 2) {
              const sameLineEnd = findInlineDisplayMathEnd(line, cursor, run)
              if (sameLineEnd !== -1) {
                count += 1
                if (count > limit) {
                  return true
                }
                cursor = sameLineEnd
                continue
              }
              if (isLeadingBlockMathOpener(line, cursor)) {
                inDisplayMath = true
                displayMathRunLength = run
                break
              }
              cursor += run
              continue
            }
            const mathEnd = findSingleDollarMathEnd(line, cursor)
            if (mathEnd !== -1) {
              count += 1
              if (count > limit) {
                return true
              }
              cursor = mathEnd + 1
              continue
            }
            cursor += 1
            continue
          }
          cursor += 1
        }
      }
    }

    if (newlineIndex === -1) {
      break
    }
    lineStart = newlineIndex + 1
  }

  return false
}
