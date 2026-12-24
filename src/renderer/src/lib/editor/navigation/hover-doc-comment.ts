import { ellipsizeCodeUnits } from '../../../../../shared/text/surrogate-safe-text-slice'

const MAX_DOC_COMMENT_LINES = 12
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

  if (last.endsWith('*/')) {
    const start = blockCommentStart(lines, end)
    if (start !== null) {
      const block = lines.slice(start, end + 1).map((line) => line.trim())
      return block.length <= MAX_DOC_COMMENT_LINES ? cleanBlockDocComment(block) : null
    }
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
    return cleanLineDocComment(block)
  }

  return null
}

/** The line that opens the block comment closed on `end`; null when `end` closes no block that starts a line. */
function blockCommentStart(lines: readonly string[], end: number): number | null {
  if (/^\/\*.*\*\/$/.test(lines[end].trim())) {
    return end
  }
  for (let i = end - 1; i >= 0; i -= 1) {
    const text = lines[i].trimStart()
    const opener = text.indexOf('/*')
    const closer = text.indexOf('*/')
    if (closer === -1) {
      if (opener === 0) {
        return i
      }
    } else if (opener <= 0 || opener > closer) {
      // An earlier comment ended here; only a nested or trailing `x /* y */` line can be passed.
      return null
    }
  }
  return null
}

function cleanLineDocComment(lines: readonly string[]): string | null {
  return finalizeDocComment(lines.map((line) => line.replace(/^(?:\/\/\/?|#)[ \t]?/, '').trimEnd()))
}

function cleanBlockDocComment(lines: readonly string[]): string | null {
  if (lines.length === 1) {
    const inner = lines[0].slice(2, -2).replace(/^\*+/, '')
    return finalizeDocComment([inner.trimEnd()])
  }

  const lastIdx = lines.length - 1
  const hasGutter = lines.slice(1, -1).some((line) => /^\*(?:\s|$)/.test(line))
  // Without a `* ` gutter, a leading `**` is Markdown bold (`**Important:**`).
  const gutter = hasGutter ? /^\*[ \t]?/ : /^\*(?!\*[^*\s])[ \t]?/
  const cleaned = lines.map((line, idx) => {
    if (idx === 0) {
      return line.replace(/^\/\*+[ \t]?/, '').trimEnd()
    }
    let text = line
    if (idx === lastIdx) {
      if (/^\*+\/$/.test(text)) {
        return ''
      }
      text = text.replace(/\*\/$/, '')
    }
    return text.replace(gutter, '').trimEnd()
  })
  return finalizeDocComment(cleaned)
}

function finalizeDocComment(lines: readonly string[]): string | null {
  const cleaned = lines.join('\n').trim()
  if (!cleaned) {
    return null
  }
  return ellipsizeCodeUnits(cleaned, MAX_DOC_COMMENT_CHARS)
}
