import { MAX_DOC_COMMENT_LINES, finalizeDocComment } from './hover-doc-comment'
import { blankNonCode } from './hover-signature-parens'

const MAX_HEADER_CHARS = 2000
// Far more than the card shows, so a huge string costs no more than a long docstring.
const MAX_BODY_CHARS = 8000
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
  const body = sourceText.slice(headerEnd, headerEnd + MAX_BODY_CHARS)
  const gap = matchAt(BEFORE_FIRST_STATEMENT, body, 0)?.[0] ?? ''
  const lineBreak = gap.lastIndexOf('\n')
  if (lineBreak !== -1 && gap.length - lineBreak - 1 <= header.search(/\S/)) {
    return null
  }
  const open = matchAt(STRING_START, body, gap.length)
  if (!open) {
    return null
  }
  const [opener, prefix, quote] = open
  const textStart = gap.length + opener.length
  const textEnd = stringEnd(body, textStart, quote)
  if (textEnd === null) {
    return null
  }
  const isCut = textEnd === body.length
  // `"a" % b` is an expression, not a docstring.
  if (!isCut && !matchAt(STATEMENT_END, body, textEnd + quote.length)) {
    return null
  }
  const text = body.slice(textStart, textEnd) + (isCut ? '…' : '')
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

/** Index of the closing quote, `body.length` when the string runs past the cap, or null when unterminated. */
function stringEnd(body: string, start: number, quote: string): number | null {
  const marks = new RegExp(
    String.raw`\\(?:\r\n|[\s\S])|${quote}${quote.length === 1 ? '|\\n' : ''}`,
    'g'
  )
  marks.lastIndex = start
  for (let mark = marks.exec(body); mark; mark = marks.exec(body)) {
    if (mark[0] === quote) {
      return mark.index
    }
    if (mark[0] === '\n') {
      return null
    }
  }
  return body.length === MAX_BODY_CHARS ? body.length : null
}

function cleanDocstring(text: string): string | null {
  const startsBelowQuotes = /^\s*\n/.test(text)
  const all = (startsBelowQuotes ? text.replace(/^\s*\n/, '') : text.trimStart())
    .trimEnd()
    .split('\n')
  const shown = all.slice(0, MAX_DOC_COMMENT_LINES).map((line) => line.trimEnd())
  // Text beside the opening quotes has no indentation of its own to compare.
  const firstIndented = startsBelowQuotes ? 0 : 1
  const indent = Math.min(
    ...shown
      .slice(firstIndented)
      .filter(Boolean)
      .map((line) => line.search(/\S/))
  )
  const lines = shown.map((line, index) => (index < firstIndented ? line : line.slice(indent)))
  if (all.length > MAX_DOC_COMMENT_LINES) {
    lines.push('…')
  }
  // Markdown would turn an indented paragraph into a code block, which shows the escapes.
  const paragraphs = lines
    .join('\n')
    .replace(/(?<=\n\n)[ \t]+/g, (spaces) => '\u00a0'.repeat(spaces.length))
  return finalizeDocComment([paragraphs])
}
