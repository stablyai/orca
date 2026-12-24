import { ellipsizeCodeUnits } from '../../../../../shared/text/surrogate-safe-text-slice'

export const MAX_DOC_COMMENT_LINES = 12
const MAX_DOC_COMMENT_CHARS = 1200

/** Reads the doc comment directly above a declaration; `hashComments` is set where `#` starts a comment. */
export function extractPrecedingDocComment(
  lines: readonly string[],
  declIdx: number,
  hashComments: boolean
): string | null {
  let end = declIdx - 1
  // Skip decorator / attribute lines (`@foo`, `#[derive(...)]`) directly above the declaration.
  while (end >= 0 && /^\s*(?:@[\w.]+|#\[)/.test(lines[end])) {
    end -= 1
  }
  if (end < 0) {
    return null
  }

  const last = lines[end].trim()
  if (!last) {
    return null
  }

  // Block doc comment (`/** ... */` or `/* ... */`).
  if (last.endsWith('*/')) {
    const block: string[] = []
    for (let i = end; i >= Math.max(0, end - MAX_DOC_COMMENT_LINES + 1); i -= 1) {
      const text = lines[i].trim()
      block.unshift(text)
      if (text.startsWith('/*')) {
        return cleanDocComment(block)
      }
    }
    return null
  }

  // Contiguous line comments (`///`, `//`, and `#` where the language uses it).
  const lineComment = hashComments ? /^(?:\/\/|#)/ : /^\/\//
  if (lineComment.test(last)) {
    const block: string[] = []
    for (let i = end; i >= Math.max(0, end - MAX_DOC_COMMENT_LINES + 1); i -= 1) {
      const text = lines[i].trim()
      if (!lineComment.test(text)) {
        break
      }
      block.unshift(text)
    }
    return cleanDocComment(block)
  }

  return null
}

function cleanDocComment(lines: readonly string[]): string | null {
  const cleaned = lines
    .map((line) =>
      line
        .replace(/^\/\*\*?/, '')
        .replace(/\*\/$/, '')
        .replace(/^\s*\*\s?/, '')
        .replace(/^(?:\/\/\/?|#)\s?/, '')
        .trimEnd()
    )
    .filter((line, idx, arr) => !(line.trim() === '' && (idx === 0 || idx === arr.length - 1)))
    .join('\n')
    .trim()
  if (!cleaned) {
    return null
  }
  return ellipsizeCodeUnits(cleaned, MAX_DOC_COMMENT_CHARS)
}
