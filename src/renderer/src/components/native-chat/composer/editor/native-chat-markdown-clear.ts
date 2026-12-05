import type { Nodes } from 'mdast'
import { markdownNodes } from './markdown/native-chat-composer-markdown-syntax'
import type { TextRange } from './native-chat-composer-input'
import { edit, type MarkdownFormatEdit } from './native-chat-markdown-line-prefix'

type Change = { from: number; to: number; insert: string }

/** Whether the source shows exactly `literal`, with nothing in it taken for formatting. */
function rendersAs(source: string, literal: string): boolean {
  const root = markdownNodes(source)[0]
  if (root.type !== 'root' || root.children.length !== 1 || root.children[0].type !== 'paragraph') {
    return false
  }
  // A bare address shows as itself though it parses as a link.
  const shown = root.children[0].children.map((node) => {
    const text = node.type === 'link' ? node.children[0] : node
    return text?.type === 'text' ? text.value : null
  })
  return !shown.includes(null) && shown.join('') === literal
}

// A table cell's `\|` is matched first and stays, or the pipe would split the cell.
const MARKUP = /\\\||[\\*_~`[\]<>#]/g
const PUNCTUATION = /\\\||[!-/:-@[-`{-~]/g

function escapeMatches(text: string, pattern: RegExp): string {
  return text.replace(pattern, (match) => (match === '\\|' ? match : `\\${match}`))
}

/** A code span's text without its fence, escaped only as far as it takes to show the same. */
function codeText(span: string): string {
  const fence = /^`*/.exec(span)![0].length
  const inner = span.slice(fence, span.length - fence)
  const body = /^ .*[^ ].* $/.test(inner) ? inner.slice(1, -1) : inner
  const literal = body.replaceAll('\\|', '|')
  return (
    [body, escapeMatches(body, MARKUP)].find((source) => rendersAs(source, literal)) ??
    escapeMatches(body, PUNCTUATION)
  )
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
 * Removes the markers of the inline styles wholly inside the selection. Code blocks, escapes,
 * pills and anything else the parser does not read as formatting stay as they are.
 */
export function clearInlineEdit(
  text: string,
  start: number,
  end: number,
  pills: readonly TextRange[]
): MarkdownFormatEdit {
  const changes = markdownNodes(text)
    .filter(({ position }) => position!.start.offset! >= start && position!.end.offset! <= end)
    .flatMap((node) => removals(node, text))
    // A pill's token can read as markdown, as a bot mention's link does.
    .filter(({ from, to }) => !pills.some((pill) => from < pill.to && to > pill.from))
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
