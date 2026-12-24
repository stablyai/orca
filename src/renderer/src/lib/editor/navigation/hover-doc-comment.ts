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

  const lineComment = hashComments ? /^(?:\/\/|#)/ : /^\/\//
  if (lineComment.test(last)) {
    // A `// ... */` or `# ... */` line can still close an unclosed multi-line `/*` block above it.
    if (last.endsWith('*/')) {
      const enclosingBlock = collectEnclosingBlockComment(lines, end)
      if (enclosingBlock) {
        return cleanBlockDocComment(enclosingBlock)
      }
    }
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

  // Block doc comment (`/** ... */` or `/* ... */`).
  if (last.endsWith('*/')) {
    const block: string[] = []
    for (let i = end; i >= Math.max(0, end - MAX_DOC_COMMENT_LINES + 1); i -= 1) {
      const text = lines[i].trim()
      block.unshift(text)
      if (text.startsWith('/*') && (i < end || text.length >= 4)) {
        return cleanBlockDocComment(block)
      }
    }
    return null
  }

  return null
}

function collectEnclosingBlockComment(lines: readonly string[], end: number): string[] | null {
  const block: string[] = [lines[end].trim()]
  for (let i = end - 1; i >= Math.max(0, end - MAX_DOC_COMMENT_LINES + 1); i -= 1) {
    const text = lines[i].trim()
    // Stop at any prior closer so an earlier closed `/* ... */` block cannot leak code in between.
    if (text.includes('*/')) {
      return null
    }
    block.unshift(text)
    if (text.startsWith('/*')) {
      return block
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
    // Strip a single gutter `*`, keeping gutterless Markdown bold (`**Important:**`).
    return text.replace(/^\*(?!\*[^*\s])[ \t]?/, '').trimEnd()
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
