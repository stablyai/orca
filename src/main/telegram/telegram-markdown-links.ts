// Inline Markdown link parsing for Telegram formatting; destinations follow CommonMark paren rules.

// Why: a label stops at an unescaped `[`, and a `[` after an odd backslash run is escaped and
// never opens one, so each bracket run is scanned once, not once per opener.
const LINK_OPEN_RE = /\[(?<=(?:^|[^\\])(?:\\\\)*\[)((?:\\[^]|[^[\]\\])+)\]\(/g
// Code spans (\uE000 placeholders) or whitespace end a destination.
const DESTINATION_STOP_RE = /[\s\uE000]/g
const PAREN_OR_ESCAPE_RE = /\\[^]|[()]/g
// Only `\(`/`\)` are undone; other backslashes in hrefs stay literal, as before.
const ESCAPED_PAREN_RE = /\\([()])/g

/** Maps each unescaped `(` to its balanced `)` in one pass. */
function matchParens(text: string): Map<number, number> {
  const closes = new Map<number, number>()
  const opens: number[] = []
  for (const { 0: token, index } of text.matchAll(PAREN_OR_ESCAPE_RE)) {
    if (token === '(') {
      opens.push(index)
    } else if (token === ')') {
      const open = opens.pop()
      if (open !== undefined) {
        closes.set(open, index)
      }
    }
  }
  return closes
}

/** Replaces `[label](url)` links; per CommonMark the URL may hold balanced or escaped parens. */
export function replaceInlineLinks(
  text: string,
  onLink: (label: string, url: string, rawUrl: string) => string
): string {
  if (!text.includes('](')) {
    return text
  }
  const closes = matchParens(text)
  const parts: string[] = []
  let last = 0
  let stop = -1
  for (const match of text.matchAll(LINK_OPEN_RE)) {
    const destStart = match.index + match[0].length
    const close = closes.get(destStart - 1)
    if (match.index < last || close === undefined || close === destStart) {
      continue
    }
    // Why: destStart only grows, so the whitespace search resumes rather than rescans.
    if (stop < destStart) {
      DESTINATION_STOP_RE.lastIndex = destStart
      stop = DESTINATION_STOP_RE.exec(text)?.index ?? text.length
    }
    if (stop < close) {
      continue
    }
    const rawUrl = text.slice(destStart, close)
    const url = rawUrl.replace(ESCAPED_PAREN_RE, '$1')
    parts.push(text.slice(last, match.index), onLink(match[1] ?? '', url, rawUrl))
    last = close + 1
  }
  parts.push(text.slice(last))
  return parts.join('')
}
