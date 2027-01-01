import { ellipsizeCodeUnits } from '../../../../../shared/text/surrogate-safe-text-slice'
import { annotationsStart, previousLineStart } from './hover-annotation-lines'
import type { LanguageFamilyId } from './language-grammar-registry'

export const MAX_DOC_COMMENT_LINES = 12
const MAX_DOC_COMMENT_CHARS = 1200
// Go's own rule (go/ast): these lines are tool directives, not documentation.
const GO_DIRECTIVE_LINE = /^\/\/(?:(?:line|extern|export) |[a-z0-9]+:[a-z0-9])/

/** Reads the doc comment directly above a declaration; `hashComments` is set where `#` starts a comment. */
export function extractPrecedingDocComment(
  sourceText: string,
  declarationStart: number,
  hashComments: boolean,
  family: LanguageFamilyId = 'ecmascript'
): string | null {
  let pos = annotationsStart(sourceText, declarationStart, family)
  function previousLine(): string {
    const end = pos - 1
    pos = previousLineStart(sourceText, pos)
    return sourceText.slice(pos, end).trim()
  }

  let last = pos > 0 ? previousLine() : ''
  if (!last) {
    return null
  }

  const lineComment = hashComments ? /^(?:\/\/|#)/ : /^\/\//
  const block = [last]
  if (last.endsWith('*/')) {
    if (/^\/\*.*\*\/$/.test(last)) {
      return cleanBlockDocComment(block)
    }
    // A distant opener can distinguish a long block from a literal `// ... */`.
    while (pos > 0 && (block.length < MAX_DOC_COMMENT_LINES || lineComment.test(last))) {
      const text = previousLine()
      const opener = text.indexOf('/*')
      const closer = text.indexOf('*/')
      if (closer === -1 && opener === 0) {
        if (block.length === MAX_DOC_COMMENT_LINES) {
          return null
        }
        block.unshift(text)
        return cleanBlockDocComment(block)
      }
      if (block.length < MAX_DOC_COMMENT_LINES) {
        block.unshift(text)
      }
      if (closer !== -1 && (opener <= 0 || opener > closer)) {
        break
      }
    }
  }

  if (!lineComment.test(last)) {
    return null
  }
  while (pos > 0 && block.length < MAX_DOC_COMMENT_LINES && lineComment.test(block[0])) {
    block.unshift(previousLine())
  }
  let start = block.length - 1
  while (start > 0 && lineComment.test(block[start - 1])) {
    start--
  }
  const lines = block.slice(start)
  return cleanLineDocComment(
    family === 'go' ? lines.filter((line) => !GO_DIRECTIVE_LINE.test(line)) : lines
  )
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

export function finalizeDocComment(lines: readonly string[]): string | null {
  const cleaned = lines.join('\n').trim()
  if (!cleaned) {
    return null
  }
  return ellipsizeCodeUnits(cleaned, MAX_DOC_COMMENT_CHARS)
}
