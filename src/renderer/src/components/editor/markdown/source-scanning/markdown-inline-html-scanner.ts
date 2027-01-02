// Markdown's own HTML: a quoted attribute value may hold `<` and `>`.
const QUOTED_VALUE = String.raw`"[^"<>]*"|'[^'<>]*'|"[^"\n<>]*[<>][^"\n]*"|'[^'\n<>]*[<>][^'\n]*'`
const ATTRIBUTE = String.raw`\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:${QUOTED_VALUE}|[^\s"'=<>\x60]+))?`
const MARKDOWN_HTML = String.raw`<!--[\s\S]*?-->|<\/[A-Za-z][A-Za-z0-9-]*\s*>|<[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*\s*\/?>`
// Tag-like text such as `<T: Display>` is kept verbatim too.
const INLINE_HTML_PATTERN = new RegExp(
  String.raw`${MARKDOWN_HTML}|<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>`,
  'y'
)
const WHOLE_MARKDOWN_HTML = new RegExp(`^(?:${MARKDOWN_HTML})$`)

/** Whether Markdown reads this inline source as HTML, which renders no text, rather than as tag-like text. */
export function isMarkdownInlineHtml(source: string): boolean {
  return WHOLE_MARKDOWN_HTML.test(source)
}

/** Create a lookup for the end of the inline HTML tag or comment starting at an offset. */
export function createInlineHtmlEndFinder(source: string): (index: number) => number | null {
  const lastCommentClose = source.lastIndexOf('-->')
  return (index) => {
    // An unterminated comment cannot match; skipping it keeps repeated openers linear.
    if (source.startsWith('<!--', index) && index + 4 > lastCommentClose) {
      return null
    }
    INLINE_HTML_PATTERN.lastIndex = index
    return INLINE_HTML_PATTERN.test(source) ? INLINE_HTML_PATTERN.lastIndex : null
  }
}
