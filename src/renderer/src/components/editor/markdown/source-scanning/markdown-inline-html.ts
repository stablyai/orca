// Match Markdown attribute syntax so comparisons such as x<y and [docs] > 0 stay prose.
const INLINE_HTML_PATTERN =
  /^<\/[A-Za-z][\w.:-]*\s*>|^<[A-Za-z][\w.:-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/

const SPECIAL_OPENER = /^(?:<!--|<\?|<!\[CDATA\[|<![a-zA-Z]+\s)/

/** Scan forward, keeping inline markup within one paragraph. */
export function createMarkdownInlineHtmlMatcher(source: string): (index: number) => number | null {
  // List markers on a continuation line can be literal text inside a quoted attribute.
  const boundary = /(?:\r\n|\r(?!\n)|\n)[ \t]*(?=[\r\n])/g
  let end = -1
  const nextClose = new Map<string, number>()
  return (index) => {
    if (index > end) {
      boundary.lastIndex = index
      end = boundary.exec(source)?.index ?? source.length
    }
    const rest = source.slice(index, end)
    const opener = SPECIAL_OPENER.exec(rest)?.[0]
    if (!opener) {
      const tag = INLINE_HTML_PATTERN.exec(rest)?.[0]
      return tag ? index + tag.length : null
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
      (at >= end && !/(?:^|[\r\n]) {0,3}$/.test(source.slice(Math.max(0, index - 4), index)))
    ) {
      return null
    }
    return at + close.length
  }
}
