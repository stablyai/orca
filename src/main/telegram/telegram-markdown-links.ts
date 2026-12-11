// Markdown link destinations for the Telegram formatter: balanced or backslash-escaped parentheses.

const SAFE_LINK_PROTOCOL = /^(?:https?:|tg:)/i

const LINK_START = /\[([^\]]+)\]\(/g

/** The destination from just after `(`: no whitespace or placeholder sentinels, escapes kept;
 *  null leaves the Markdown as text (#63709). */
function readMarkdownLinkDestination(
  text: string,
  start: number
): { url: string; end: number } | null {
  let url = ''
  let depth = 1
  let index = start
  while (index < text.length) {
    const char = text[index]!
    if (char === '\\' && (text[index + 1] === '(' || text[index + 1] === ')')) {
      url += char + (text[index + 1] ?? '')
      index += 2
      continue
    }
    if (char === '\uE000' || /\s/.test(char)) {
      return null
    }
    if (char === '(') {
      depth += 1
    } else if (char === ')') {
      depth -= 1
      if (depth === 0) {
        return { url, end: index + 1 }
      }
    }
    url += char
    index += 1
  }
  return null
}

/** Replaces `[label](destination)` links; a null answer keeps the `label (url)` text, and an
 *  unparseable destination stays as written. */
export function replaceMarkdownLinks(
  text: string,
  toLink: (label: string, url: string) => string | null
): string {
  let out = ''
  let from = 0
  for (let match = LINK_START.exec(text); match !== null; match = LINK_START.exec(text)) {
    const label = match[1] ?? ''
    const destination = readMarkdownLinkDestination(text, match.index + match[0].length)
    if (!destination) {
      continue
    }
    out += text.slice(from, match.index)
    from = destination.end
    LINK_START.lastIndex = destination.end
    const link = toLink(label, destination.url)
    out += link ?? `${label} (${destination.url})`
  }
  return out + text.slice(from)
}

/** Keeps only Telegram-safe destinations, with a destination's escaped parentheses spelled out. */
export function telegramLinkHref(url: string): string | null {
  if (!SAFE_LINK_PROTOCOL.test(url)) {
    return null
  }
  return url.replace(/\\([()])/g, '$1')
}
