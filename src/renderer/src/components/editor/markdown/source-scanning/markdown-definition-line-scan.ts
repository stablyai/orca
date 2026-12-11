import { isMarkdownReferenceLabelWhitespace as isWhitespace } from './markdown-reference-link-normalization'

export type MarkdownDefinitionKind = 'footnote' | 'reference'

const UNCLOSED_DOUBLE_QUOTED_TITLE = /^(?:\\"?|[^"\\])*$/
const HTML_TAG = /<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*)?\/?>/g

// Same line starts as `^` in a multiline regex.
function isLineBreak(code: number): boolean {
  return code === 10 || code === 13 || code === 0x2028 || code === 0x2029
}

function isSpaceOrTab(code: number): boolean {
  return code === 32 || code === 9
}

/** Skips the indentation, blockquote markers and list-item markers a definition can sit behind. */
function skipContainerPrefix(content: string, start: number): number {
  let index = start
  for (;;) {
    const code = content.charCodeAt(index)
    if (isSpaceOrTab(code) || code === 62) {
      index += 1
      continue
    }
    if (
      (code === 45 || code === 43 || code === 42) &&
      isSpaceOrTab(content.charCodeAt(index + 1))
    ) {
      index += 2
      continue
    }
    let digitsEnd = index
    while (digitsEnd - index < 9 && isDigit(content.charCodeAt(digitsEnd))) {
      digitsEnd += 1
    }
    const delimiter = content.charCodeAt(digitsEnd)
    if (
      digitsEnd > index &&
      (delimiter === 46 || delimiter === 41) &&
      isSpaceOrTab(content.charCodeAt(digitsEnd + 1))
    ) {
      index = digitsEnd + 2
      continue
    }
    return index
  }
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

/** Index after `]:` and its whitespace, or -1 when the bracket does not close a definition label. */
function findDefinitionBodyStart(
  content: string,
  close: number,
  kind: MarkdownDefinitionKind
): number {
  if (content.charCodeAt(close + 1) !== 58) {
    return -1
  }
  let index = close + 2
  while (isWhitespace(content.charCodeAt(index))) {
    index += 1
  }
  if (index === close + 2) {
    return -1
  }
  return kind === 'footnote' || index < content.length ? index : -1
}

/** The rich editor swaps inline HTML for a space-free placeholder before it parses. */
function withInlineHtmlCollapsed(line: string): string {
  // Only text before the last `-->` can hold a whole comment, which keeps the lazy match linear.
  const commentsEnd = line.lastIndexOf('-->') + 3
  const collapsed =
    commentsEnd < 3
      ? line
      : line.slice(0, commentsEnd).replace(/<!--.*?-->/g, 'x') + line.slice(commentsEnd)
  return collapsed.replace(HTML_TAG, 'x')
}

/** Whether a destination, then at most a title, fills the rest of the line. */
function endsLikeReferenceDefinition(content: string, bodyStart: number): boolean {
  let start = bodyStart
  // A destination on the next line of a blockquote follows that line's markers.
  while (isWhitespace(content.charCodeAt(start)) || content.charCodeAt(start) === 62) {
    start += 1
  }
  let end = start
  while (end < content.length && !isLineBreak(content.charCodeAt(end))) {
    end += 1
  }
  // The parser trims the line, no-break spaces included.
  const line = content.slice(start, end).trimEnd()
  if (line.startsWith('<') && line.includes('>')) {
    return true
  }
  const rest = withInlineHtmlCollapsed(line)
  const afterDestination = rest.replace(/^\S+[ \t]*/, '')
  if (afterDestination === '') {
    return rest !== ''
  }
  const title = afterDestination.slice(1)
  // A title left open on this line may close on a later one.
  switch (afterDestination[0]) {
    case '"':
      return /"[ \t]*$/.test(title) || UNCLOSED_DOUBLE_QUOTED_TITLE.test(title)
    case "'":
      return /'[ \t]*$/.test(title) || !title.includes("'")
    case '(':
      return /\)[ \t]*$/.test(title) || !title.includes(')')
    default:
      return false
  }
}

/** First `]` at or after `close` that no backslash escapes, or Infinity when the rest has none. */
function findUnescapedClose(content: string, close: number): number {
  for (let index = close; index !== -1; index = content.indexOf(']', index + 1)) {
    if (!isEscaped(content, index)) {
      return index
    }
  }
  return Infinity
}

/** Last unescaped `[` in `[floor, before)`, or -1: the parser's label holds none. */
function findLastUnescapedOpen(content: string, before: number, floor: number): number {
  let index = content.lastIndexOf('[', before - 1)
  while (index >= floor && isEscaped(content, index)) {
    index = content.lastIndexOf('[', index - 1)
  }
  return index >= floor ? index : -1
}

function isEscaped(content: string, index: number): boolean {
  let backslashes = 0
  while (content.charCodeAt(index - backslashes - 1) === 92) {
    backslashes += 1
  }
  return backslashes % 2 === 1
}

type LabelClose = { index: number; bodyStart: number; endsLikeDefinition: boolean | null }

function closesDefinition(content: string, close: LabelClose, confirm: boolean): boolean {
  if (close.bodyStart === -1) {
    return false
  }
  if (!confirm) {
    return true
  }
  close.endsLikeDefinition ??= endsLikeReferenceDefinition(content, close.bodyStart)
  return close.endsLikeDefinition
}

/**
 * Linear form of `^<containers>\[label\]:\s+\S`: one closing-bracket search serves every line before it.
 * A label ends at its first `]` (the encoder's rule), or at its first unescaped `]` when no
 * unescaped `[` comes before it (the parser's rule).
 * `confirmBehindContainers` is for callers with no parser to confirm a match: a definition behind a
 * container marker must then also end like one, so `- [Fixed]: crash on start` stays prose.
 */
export function hasMarkdownDefinitionLine(
  content: string,
  kind: MarkdownDefinitionKind,
  confirmBehindContainers = false
): boolean {
  const first: LabelClose = { index: -1, bodyStart: -1, endsLikeDefinition: null }
  const unescaped: LabelClose = { index: -1, bodyStart: -1, endsLikeDefinition: null }
  let lastOpen = -1
  let lineStart = 0
  while (lineStart < content.length) {
    const open = skipContainerPrefix(content, lineStart)
    const labelStart = kind === 'footnote' ? open + 2 : open + 1
    if (
      content.charCodeAt(open) === 91 &&
      (kind === 'reference' || content.charCodeAt(open + 1) === 94) &&
      labelStart < content.length &&
      content.charCodeAt(labelStart) !== 93
    ) {
      if (first.index < labelStart) {
        first.index = content.indexOf(']', labelStart)
        if (first.index === -1) {
          return false
        }
        first.bodyStart = findDefinitionBodyStart(content, first.index, kind)
        first.endsLikeDefinition = null
      }
      if (unescaped.index < first.index) {
        unescaped.index = findUnescapedClose(content, first.index)
        unescaped.bodyStart = findDefinitionBodyStart(content, unescaped.index, kind)
        unescaped.endsLikeDefinition = null
        lastOpen =
          unescaped.bodyStart === -1
            ? -1
            : findLastUnescapedOpen(content, unescaped.index, labelStart)
      }
      const confirm = confirmBehindContainers && kind === 'reference' && open !== lineStart
      if (
        closesDefinition(content, first, confirm) ||
        (lastOpen < labelStart && closesDefinition(content, unescaped, confirm))
      ) {
        return true
      }
    }
    lineStart = open
    while (lineStart < content.length && !isLineBreak(content.charCodeAt(lineStart))) {
      lineStart += 1
    }
    lineStart += 1
  }
  return false
}
