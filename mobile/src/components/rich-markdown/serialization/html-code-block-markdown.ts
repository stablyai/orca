import { textContent } from './html-inline-markdown'
import { codeFenceFor } from './markdown-code-fence'

/** A PRE as a fenced block, written the same at top level and inside list items. */
export function codeBlockMarkdown(pre: Element): string {
  const language = (pre.getAttribute('data-language') ?? '')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/`/g, '&#96;')
  // A pre's last line break draws no line: the reader's extra newline, or the placeholder a browser leaves after Enter.
  const text = textContent(pre)
  const code = text.replace(/\n$/, '')
  const fence = codeFenceFor(code)
  return text ? `${fence}${language}\n${code}\n${fence}` : `${fence}${language}\n${fence}`
}
