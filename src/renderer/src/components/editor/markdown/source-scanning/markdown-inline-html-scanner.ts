const INLINE_HTML_PATTERN = /<!--[\s\S]*?-->|<\/?[A-Za-z][\w.:-]*(?:\s[^<>]*?)?\/?>/y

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
