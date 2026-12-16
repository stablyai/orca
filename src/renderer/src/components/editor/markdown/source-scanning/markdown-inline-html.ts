// The editor uses this exact grammar before splitting tables and when escaping saved cell contents.
export const RAW_INLINE_HTML_PATTERN = /^<!--[\s\S]*?-->|^<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>/

// Match Markdown attribute syntax so comparisons such as x<y and [docs] > 0 stay prose.
const INLINE_HTML_PATTERN =
  /^<\/[A-Za-z][\w.:-]*\s*>|^<[A-Za-z][\w.:-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/

const SPECIAL_OPENER = /^(?:<!--|<\?|<!\[CDATA\[|<![a-zA-Z]+\s)/

/** Protect inline HTML during reference expansion without changing the editor’s raw HTML transport. */
export function createMarkdownInlineHtmlMatcher(
  source: string,
  cellEnds: readonly number[] = []
): (index: number) => number | null {
  // List markers on a continuation line can be literal text inside a quoted attribute.
  const boundary = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?=[\r\n])/g
  let cell = 0
  let end = -1
  const nextClose = new Map<string, number>()
  return (index) => {
    if (index > end) {
      boundary.lastIndex = index
      end = boundary.exec(source)?.index ?? source.length
    }
    while (cell < cellEnds.length && cellEnds[cell] <= index) {
      cell++
    }
    const cellEnd = cellEnds[cell] ?? source.length
    const rest = source.slice(index, end)
    const opener = SPECIAL_OPENER.exec(rest)?.[0]
    if (!opener) {
      const tag = INLINE_HTML_PATTERN.exec(rest)?.[0]
      // Only legacy raw atoms protect pipes from the table parser.
      if (
        !tag ||
        (index + tag.length > cellEnd && RAW_INLINE_HTML_PATTERN.exec(rest)?.[0] !== tag)
      ) {
        return null
      }
      return index + tag.length
    }
    if (opener === '<!--' && (rest.startsWith('<!-->') || rest.startsWith('<!--->'))) {
      return index + (rest[4] === '>' ? 5 : 6)
    }
    const close =
      opener === '<!--' ? '-->' : opener === '<?' ? '?>' : opener === '<![CDATA[' ? ']]>' : '>'
    // Cache delimiters across paragraphs so repeated unterminated openers stay linear.
    const start = index + opener.length
    let at = nextClose.get(close)
    if (at === undefined || (at !== -1 && at < start)) {
      at = source.indexOf(close, start)
      nextClose.set(close, at)
    }
    // A standalone HTML comment or declaration can contain blank lines.
    if (
      at === -1 ||
      (at >= cellEnd && opener !== '<!--') ||
      (at >= end && !/(?:^|[\r\n]) {0,3}$/.test(source.slice(Math.max(0, index - 4), index)))
    ) {
      return null
    }
    return at + close.length
  }
}
