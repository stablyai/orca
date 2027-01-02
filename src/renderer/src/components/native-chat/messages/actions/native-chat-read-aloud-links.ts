/** Strips Markdown images and link syntax (keeping labels) from Read Aloud speech text. */

import { htmlTagEnd, nextBlockBoundary } from './native-chat-read-aloud-blocks'
import {
  MAX_REFERENCE_LABEL_LENGTH,
  normalizeReferenceLabel
} from './native-chat-read-aloud-definitions'
import {
  buildLinkScanTables,
  findClosingParen,
  matchBrackets,
  matchParens
} from './native-chat-read-aloud-tables'

/**
 * Whether `text[start, end)` names a defined reference. The length check comes before slicing so
 * overlapping overlong labels cost O(1) each instead of re-normalizing the same long span.
 */
function hasReferenceDefinition(
  text: string,
  start: number,
  end: number,
  definitions: Set<string>
): boolean {
  if (start >= end || end - start > MAX_REFERENCE_LABEL_LENGTH) {
    return false
  }
  const label = normalizeReferenceLabel(text.slice(start, end))
  return label.length > 0 && definitions.has(label)
}

/**
 * Drop images (inline, reference or shortcut style) and keep link labels, including images nested
 * in a label. Ranges are processed with an explicit stack (no recursion), and every construct is
 * located through the precomputed bracket pairs, so the whole pass stays linear. An unmatched `[`
 * is kept as prose and scanning continues; an unclosed `(` destination emits the rest literally.
 * Reference and shortcut forms (`[text][label]`, `![alt][label]`, `![alt]`) are only links/images
 * when their label has a reference definition; otherwise the markup is literal text as written.
 */
export function stripImagesAndLinks(
  text: string,
  definitions: Set<string>,
  rejectRange?: (start: number, end: number) => boolean
): string {
  const matches = matchBrackets(text)
  const parens = matchParens(text)
  const tables = buildLinkScanTables(text)
  const nextBoundary = nextBlockBoundary(text)
  // Inline constructs live inside one Markdown block: a bracket pair that crosses a blank line or
  // another block start (fence, heading, quote, list item, rule) is literal text, not a link.
  const pairsWithinBlock = (open: number, close: number, rangeEnd: number): boolean =>
    close !== -1 && close < rangeEnd && nextBoundary[open + 1] > close
  const pending: ([number, number] | string)[] = [[0, text.length]]
  // Bound the scan by the matching `)` when one exists inside the block, otherwise fall back to
  // the whitespace-bounded title parse; a failed bounded attempt retries once unbounded. Both
  // paths stop at the next block boundary: a destination or title cannot cross into a new block.
  const findLinkEnd = (open: number, rangeEnd: number): number => {
    const blockEnd = Math.min(rangeEnd, nextBoundary[open + 1])
    const limit = parens[open]
    if (limit !== -1 && limit < blockEnd) {
      const bounded = findClosingParen(text, open, limit + 1, tables, true, rejectRange)
      if (bounded !== -1) {
        return bounded
      }
    }
    return findClosingParen(text, open, blockEnd, tables, false, rejectRange)
  }
  let result = ''
  while (pending.length > 0) {
    const item = pending.pop() as [number, number] | string
    if (typeof item === 'string') {
      result += item
      continue
    }
    let index = item[0]
    const end = item[1]
    while (index < end) {
      const char = text[index]
      // HTML tags are copied verbatim so brackets or `![` inside attributes are not links.
      if (char === '<') {
        const tagEnd = htmlTagEnd(text, index, end)
        if (tagEnd !== -1) {
          result += text.slice(index, tagEnd)
          index = tagEnd
          continue
        }
      }
      if (char === '!' && index + 1 < end && text[index + 1] === '[') {
        const close = matches[index + 1]
        if (!pairsWithinBlock(index + 1, close, end)) {
          result += '!'
          index += 1
          continue
        }
        const next = close + 1 < end ? text[close + 1] : ''
        if (next === '(') {
          const parenEnd = findLinkEnd(close + 1, end)
          if (parenEnd === -1) {
            result += '!'
            index += 1
            continue
          }
          result += ' '
          index = parenEnd + 1
          continue
        }
        if (next === '[') {
          const refEnd = matches[close + 1]
          if (!pairsWithinBlock(close + 1, refEnd, end)) {
            result += '!'
            index += 1
            continue
          }
          const labelStart = refEnd === close + 2 ? index + 2 : close + 2
          const labelEnd = refEnd === close + 2 ? close : refEnd
          if (!hasReferenceDefinition(text, labelStart, labelEnd, definitions)) {
            result += '!'
            index += 1
            continue
          }
          result += ' '
          index = refEnd + 1
          continue
        }
        // Shortcut image `![alt]`: only an image when `alt` has a reference definition.
        if (!hasReferenceDefinition(text, index + 2, close, definitions)) {
          result += '!'
          index += 1
          continue
        }
        result += ' '
        index = close + 1
        continue
      }
      if (char === '[') {
        const close = matches[index]
        if (!pairsWithinBlock(index, close, end)) {
          result += '['
          index += 1
          continue
        }
        const next = close + 1 < end ? text[close + 1] : ''
        if (next === '(') {
          const parenEnd = findLinkEnd(close + 1, end)
          if (parenEnd === -1) {
            // Malformed destination: keep this `[` as prose and keep scanning after it.
            result += '['
            index += 1
            continue
          }
          // Clean the label before the text that follows the link.
          pending.push([parenEnd + 1, end])
          if (close > index + 1) {
            pending.push([index + 1, close])
          }
          break
        }
        if (next === '[') {
          const refEnd = matches[close + 1]
          if (!pairsWithinBlock(close + 1, refEnd, end)) {
            result += '['
            index += 1
            continue
          }
          const labelStart = refEnd === close + 2 ? index + 1 : close + 2
          const labelEnd = refEnd === close + 2 ? close : refEnd
          if (!hasReferenceDefinition(text, labelStart, labelEnd, definitions)) {
            // Not a defined reference: keep this `[` as prose; the next group is plain too.
            result += '['
            index += 1
            continue
          }
          pending.push([refEnd + 1, end])
          if (close > index + 1) {
            pending.push([index + 1, close])
          }
          break
        }
        // Shortcut link `[label]`: a link only when `label` has a reference definition.
        if (hasReferenceDefinition(text, index + 1, close, definitions)) {
          pending.push([close + 1, end])
          if (close > index + 1) {
            pending.push([index + 1, close])
          }
          break
        }
        // Plain `[text]`: keep the brackets, clean up whatever is inside them.
        result += '['
        pending.push([close + 1, end])
        pending.push(']')
        if (close > index + 1) {
          pending.push([index + 1, close])
        }
        break
      }
      result += char
      index += 1
    }
  }
  return result
}
