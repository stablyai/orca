import { MAX_DOC_COMMENT_LINES, finalizeDocComment } from './hover-doc-comment'
import { blankNonCode } from './hover-signature-parens'

const MAX_HEADER_CHARS = 2000
const DEFINITION = /^[ \t]*(?:async[ \t]+)?(?:def|class)[ \t]/
const BEFORE_FIRST_STATEMENT = /(?:\s|#.*)*/y
const STRING_START = /([rRuU]?)("""|'''|"|')/y
const STATEMENT_END = /[ \t]*(?:[;#].*)?(?:\r?\n|$)/y

/** Reads the docstring of the Python `def` or `class` that starts at `declarationStart`. */
export function extractPythonDocstring(
  sourceText: string,
  declarationStart: number
): string | null {
  const header = sourceText.slice(declarationStart, declarationStart + MAX_HEADER_CHARS)
  const headerLength = DEFINITION.test(header) ? definitionHeaderLength(header) : 0
  if (headerLength === 0) {
    return null
  }
  const headerEnd = declarationStart + headerLength
  const gap = matchAt(BEFORE_FIRST_STATEMENT, sourceText, headerEnd)?.[0] ?? ''
  const lineBreak = gap.lastIndexOf('\n')
  if (lineBreak !== -1 && gap.length - lineBreak - 1 <= header.search(/\S/)) {
    return null
  }
  const open = matchAt(STRING_START, sourceText, headerEnd + gap.length)
  if (!open) {
    return null
  }
  const [opener, prefix, quote] = open
  const textStart = headerEnd + gap.length + opener.length
  const textEnd = stringEnd(sourceText, textStart, quote)
  // `"a" % b` is an expression, not a docstring.
  if (textEnd === null || !matchAt(STATEMENT_END, sourceText, textEnd + quote.length)) {
    return null
  }
  const text = sourceText.slice(textStart, textEnd)
  return cleanDocstring(
    /r/i.test(prefix) ? text : text.replace(/\\(?:\r?\n|([\\'"]))/g, (_match, char = '') => char)
  )
}

function matchAt(pattern: RegExp, text: string, index: number): RegExpExecArray | null {
  pattern.lastIndex = index
  return pattern.exec(text)
}

/** Length up to and including the colon that opens the body, or 0. */
function definitionHeaderLength(header: string): number {
  let depth = 0
  for (const { 0: mark, index } of blankNonCode(header, 'python').matchAll(/[()[\]{}:]/g)) {
    if (mark === ':') {
      if (depth === 0) {
        return index + 1
      }
    } else {
      depth += '([{'.includes(mark) ? 1 : -1
    }
  }
  return 0
}

function stringEnd(sourceText: string, start: number, quote: string): number | null {
  const marks = new RegExp(
    String.raw`\\(?:\r\n|[\s\S])|${quote}${quote.length === 1 ? '|\\n' : ''}`,
    'g'
  )
  marks.lastIndex = start
  for (let mark = marks.exec(sourceText); mark; mark = marks.exec(sourceText)) {
    if (mark[0] === quote) {
      return mark.index
    }
    if (mark[0] === '\n') {
      return null
    }
  }
  return null
}

function cleanDocstring(text: string): string | null {
  const all = text.trim().split('\n')
  const [first, ...rest] = all.slice(0, MAX_DOC_COMMENT_LINES).map((line) => line.trimEnd())
  const indent = Math.min(...rest.filter(Boolean).map((line) => line.search(/\S/)))
  const lines = [first, ...rest.map((line) => line.slice(indent))]
  if (all.length > MAX_DOC_COMMENT_LINES) {
    lines.push('…')
  }
  // Markdown would turn an indented paragraph into a code block, which shows the escapes.
  const paragraphs = lines
    .join('\n')
    .replace(/(?<=\n\n)[ \t]+/g, (spaces) => '\u00a0'.repeat(spaces.length))
  return finalizeDocComment([paragraphs])
}
