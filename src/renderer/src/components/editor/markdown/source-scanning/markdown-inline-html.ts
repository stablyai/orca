// Match Markdown attribute syntax so comparisons such as x<y and [docs] > 0 stay prose.
const INLINE_HTML_PATTERN =
  /^<!--[\s\S]*?-->|^<\/[A-Za-z][\w.:-]*\s*>|^<[A-Za-z][\w.:-]*(?:\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>/

export function matchMarkdownInlineHtmlEnd(
  source: string,
  index: number,
  lastCommentClose: number
): number | null {
  // An unterminated comment cannot match. Later tags must still be encoded.
  if (source.startsWith('<!--', index) && index + 4 > lastCommentClose) {
    return null
  }
  const html = source.slice(index).match(INLINE_HTML_PATTERN)?.[0]
  return html ? index + html.length : null
}
