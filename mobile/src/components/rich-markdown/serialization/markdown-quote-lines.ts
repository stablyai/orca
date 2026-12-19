import { closesFence, openingFence } from './markdown-code-fence'
import { readIndentedCode } from './markdown-indented-code'
import { interruptsParagraph } from './markdown-list-parse'

// A lazy line copies these to each level below, so quotes nested past four levels take none.
const NESTED_MARKERS = /^(?: {0,3}>[ \t]?){0,3}/

// Above a lazy line, or saved quoted as one, this can read as a table row or setext underline.
const tableOrSetextLike = (line: string) => line.includes('|') || /^(?:=+|-+)$/.test(line.trim())

function continuesParagraph(last: string, line: string, next: string): boolean {
  // Past an item's marker and one space only, so code opening the item still reads as code.
  const text = last.replace(/^ {0,3}(?:[-*+]|\d+[.)])[ \t]/, '')
  return (
    !readIndentedCode([text], 0) &&
    !tableOrSetextLike(text) &&
    !tableOrSetextLike(line) &&
    !interruptsParagraph(text, '') &&
    !interruptsParagraph(line, next)
  )
}

/** A quote's lines from `start`, one marker off, with CommonMark's lazy paragraph lines. */
export function readQuoteLines(
  lines: readonly string[],
  start: number
): { lines: string[]; end: number } {
  const quote: string[] = []
  let openFence: ReturnType<typeof openingFence> = null
  // Raw HTML runs to a blank line, so no lazy line joins it.
  let inHtml = false
  let index = start
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^ {0,3}>/.test(line)) {
      const content = line.replace(/^ {0,3}>\s?/, '')
      const text = content.replace(NESTED_MARKERS, '')
      if (!openFence) {
        openFence = openingFence(text)
      } else if (closesFence(text, openFence.fence)) {
        openFence = null
      }
      inHtml = text.trim() !== '' && (inHtml || text.trimStart().startsWith('<'))
      quote.push(content)
      continue
    }
    const last = quote.at(-1) ?? ''
    // A lazy line takes the nested markers of the line it continues, so an inner quote keeps it.
    const markers = NESTED_MARKERS.exec(last)?.[0] ?? ''
    if (
      openFence ||
      inHtml ||
      !continuesParagraph(last.slice(markers.length), line, lines[index + 1] ?? '')
    ) {
      break
    }
    quote.push(markers + line)
  }
  return { lines: quote, end: index }
}
