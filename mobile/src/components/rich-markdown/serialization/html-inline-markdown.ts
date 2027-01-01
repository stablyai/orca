import { LINE_BREAK_TAG, keepingBareUrlTails, type InlineLineBreaks } from './html-inline-elements'
import { runInline } from './html-inline-marks'
import { keepingSpelledAngles } from './markdown-spelled-angles'

export { LINE_BREAK_TAG, textContent } from './html-inline-elements'

/** Where the trailing run of `<br />` tags (spaces between them included) starts, and its length. */
export function trailingLineBreaks(markdown: string): { start: number; count: number } {
  let start = markdown.length
  let count = 0
  for (;;) {
    let end = start
    while (end > 0 && /\s/.test(markdown[end - 1] ?? '')) {
      end -= 1
    }
    if (!markdown.endsWith(LINE_BREAK_TAG, end)) {
      return { start, count }
    }
    start = end - LINE_BREAK_TAG.length
    count += 1
  }
}

export function inlineChildren(element: Element, breaks: InlineLineBreaks = 'newline'): string {
  return inlineNodesMarkdown(element.childNodes, breaks)
}

export function inlineNodesMarkdown(
  nodes: Iterable<Node>,
  breaks: InlineLineBreaks = 'newline'
): string {
  return keepingSpelledAngles(() => keepingBareUrlTails(() => runInline(nodes, breaks), breaks))
}
