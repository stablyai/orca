export const ASCII_PUNCTUATION_ESCAPE = /\\([!-/:-@[-`{-~])/g

function hasBalancedParentheses(text: string): boolean {
  let depth = 0
  for (const char of text) {
    depth += char === '(' ? 1 : char === ')' ? -1 : 0
    if (depth < 0) {
      return false
    }
  }
  return depth === 0
}

// Why: a bare space or unmatched parenthesis ends a Markdown destination, so the saved link reads back as text.
export function encodeMarkdownLinkDestination(href: string): string {
  const escaped = href
    .replace(/[ \t]/g, encodeURIComponent)
    // A final backslash would escape the closing `)`, so it is doubled like one before punctuation.
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
  return hasBalancedParentheses(href) ? escaped : escaped.replace(/[()]/g, '\\$&')
}

/** Re-encode a destination copied from Markdown source, whose backslash escapes are still raw. */
export function encodeMarkdownSourceLinkDestination(source: string): string {
  return encodeMarkdownLinkDestination(source.replace(ASCII_PUNCTUATION_ESCAPE, '$1'))
}
