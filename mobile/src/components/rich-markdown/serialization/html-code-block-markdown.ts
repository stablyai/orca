import { textContent } from './html-inline-markdown'
import { codeFenceFor } from './markdown-code-fence'

// Trailing <br> elements are caret placeholders from Enter; trailing newlines in text nodes are code.
function trailingBreakCount(node: Node): { count: number; empty: boolean } {
  let count = 0
  for (let child = node.lastChild; child; child = child.previousSibling) {
    if (child.nodeType === Node.COMMENT_NODE) {
      continue
    }
    if (child.nodeType === Node.TEXT_NODE) {
      if ((child.textContent ?? '').length > 0) {
        return { count, empty: false }
      }
      continue
    }
    if (child instanceof Element) {
      if (child.tagName.toLowerCase() === 'br') {
        count += 1
        continue
      }
      const nested = trailingBreakCount(child)
      count += nested.count
      if (!nested.empty) {
        return { count, empty: false }
      }
      continue
    }
    return { count, empty: false }
  }
  return { count, empty: true }
}

/** A PRE as a fenced block, written the same at top level and inside list items. */
export function codeBlockMarkdown(pre: Element): string {
  const language = (pre.getAttribute('data-language') ?? '')
    .replace(/\r\n?|\n/g, ' ')
    .replace(/`/g, '&#96;')
  const text = textContent(pre)
  const { count } = trailingBreakCount(pre)
  const code = count > 0 ? text.slice(0, -count) : text
  const fence = codeFenceFor(code)
  return `${fence}${language}\n${code}\n${fence}`
}
