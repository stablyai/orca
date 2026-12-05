import type { Nodes } from 'mdast'
import { markdownNodes } from './markdown/native-chat-composer-markdown-syntax'
import { edit, type MarkdownFormatEdit } from './native-chat-markdown-line-prefix'

type Change = { from: number; to: number; insert: string }

/** Whether the text reads as itself, with nothing in it taken for formatting. */
function isPlain(code: string): boolean {
  return markdownNodes(code).every(
    (node) =>
      node.type === 'root' ||
      node.type === 'paragraph' ||
      (node.type === 'text' && node.value === code)
  )
}

/** A code span's text without its fence, escaped where it would format once outside it. */
function codeText(span: string): string {
  const fence = /^`*/.exec(span)![0].length
  const inner = span.slice(fence, span.length - fence)
  const body = /^ .*[^ ].* $/.test(inner) ? inner.slice(1, -1) : inner
  // A table cell's `\|` stays as it is, or the pipe would split the cell.
  return isPlain(body) ? body : body.replace(/\\(?!\|)|[*_~`[\]<>#]/g, '\\$&')
}

/** What removing one node's inline style takes out of the text. */
function removals(node: Nodes, text: string): Change[] {
  const from = node.position!.start.offset!
  const to = node.position!.end.offset!
  if (node.type === 'inlineCode') {
    return [{ from, to, insert: codeText(text.slice(from, to)) }]
  }
  if (
    node.type !== 'strong' &&
    node.type !== 'emphasis' &&
    node.type !== 'delete' &&
    node.type !== 'link'
  ) {
    return []
  }
  const first = node.children[0]?.position?.start.offset
  const last = node.children.at(-1)?.position?.end.offset
  if (first === undefined || last === undefined) {
    return []
  }
  return [
    { from, to: first, insert: '' },
    { from: last, to, insert: '' }
  ]
}

/**
 * Removes the markers of the inline styles wholly inside the selection. Code blocks, escapes and
 * anything else the parser does not read as formatting stay as typed.
 */
export function clearInlineEdit(text: string, start: number, end: number): MarkdownFormatEdit {
  const changes = markdownNodes(text)
    .filter(({ position }) => position!.start.offset! >= start && position!.end.offset! <= end)
    .flatMap((node) => removals(node, text))
    .sort((a, b) => a.from - b.from)
  let cleared = ''
  let copied = start
  for (const change of changes) {
    cleared += text.slice(copied, change.from) + change.insert
    copied = change.to
  }
  cleared += text.slice(copied, end)
  return edit(start, end, cleared, start, start + cleared.length)
}
