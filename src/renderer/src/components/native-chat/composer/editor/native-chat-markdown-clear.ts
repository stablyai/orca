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

// They wrap text without changing what it says.
const INLINE_STYLES = new Set<string>(['strong', 'emphasis', 'delete', 'link', 'linkReference'])

/** The text a reader sees, with the blocks holding it; inline styles are left out. */
function shown(node: Nodes): string {
  if (node.type === 'text' || node.type === 'inlineCode') {
    return node.value
  }
  const inner =
    'children' in node ? node.children.map(shown).join('') : 'value' in node ? node.value : ''
  if (INLINE_STYLES.has(node.type)) {
    return inner
  }
  return node.type === 'break' ? ' ' : `<${node.type}>${inner}</${node.type}>`
}

function visibleText(source: string): string {
  return shown(markdownNodes(source)[0]).replace(/\s+/g, ' ')
}

// `\|` is matched as one, so a table cell can keep it.
const MARKUP = /\\\||[\\*_~`[\]<>#]/g
const PUNCTUATION = /\\\||[!-/:-@[-`{-~]/g
// What can still read as markdown in text that was literal, an escape already there matched whole.
const LITERAL_MARKUP = /\\[\s\S]|[*_~`[\]<>#]/g

/** A backslash before each character of the match. */
function escapeEach(match: string): string {
  return [...match].map((char) => `\\${char}`).join('')
}

/** A code span's text without its fence, escaped only as far as it takes to show the same. */
function codeText(span: string, inTable: boolean, full: boolean): string {
  const fence = /^`*/.exec(span)![0].length
  const inner = span.slice(fence, span.length - fence)
  const body = /^ .*[^ ].* $/.test(inner) ? inner.slice(1, -1) : inner
  // Only a table cell reads `\|` as a bare pipe; elsewhere the backslash is part of the code.
  const literal = inTable ? body.replaceAll('\\|', '|') : body
  const escape = (pattern: RegExp): string =>
    body.replace(pattern, (match) => (inTable && match === '\\|' ? match : escapeEach(match)))
  const candidates = full ? [] : [body, escape(MARKUP)]
  return candidates.find((source) => rendersAs(source, literal)) ?? escape(PUNCTUATION)
}

// What a line would begin a block with: the escape goes before it, or before an item's `.`.
const BLOCK_MARKER =
  /^(?:\d{1,9}(?=[.)](?:\s|$))|(?=#{1,6}(?:\s|$)|>|[-+*](?:\s|$)|(?:---|___|\*\*\*|```|~~~)|=+\s*$))/

/** Backslashes for the lines that removing an opening marker would turn into another block. */
function blockEscapes(text: string, paragraph: Nodes, changes: readonly Change[]): Change[] {
  const from = paragraph.position!.start.offset!
  const body = text.slice(from, paragraph.position!.end.offset!)
  const starts = [...body.matchAll(/(?<=^|\n)[ \t>]*/g)].map((m) => from + m.index + m[0].length)
  return starts.flatMap((start) => {
    let at = start
    let next = changes.find((change) => change.from === at && change.insert === '')
    while (next && next.to > at) {
      at = next.to
      next = changes.find((change) => change.from === at && change.insert === '')
    }
    const match = at > start ? BLOCK_MARKER.exec(text.slice(at).split('\n')[0]) : null
    const to = at + (match?.[0].length ?? 0)
    return match ? [{ from: to, to, insert: '\\' }] : []
  })
}

/** What removing one node's inline style takes out of the text. */
function removals(node: Nodes, text: string, tables: readonly Nodes[], full: boolean): Change[] {
  const from = node.position!.start.offset!
  const to = node.position!.end.offset!
  if (node.type === 'inlineCode') {
    const inTable = tables.some(
      ({ position }) => position!.start.offset! <= from && position!.end.offset! >= to
    )
    return [{ from, to, insert: codeText(text.slice(from, to), inTable, full) }]
  }
  if (
    node.type !== 'strong' &&
    node.type !== 'emphasis' &&
    node.type !== 'delete' &&
    node.type !== 'link' &&
    node.type !== 'linkReference'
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

/** Backslashes for the markdown characters that were literal text before the styles came off. */
function literalEscapes(node: Nodes, text: string): Change[] {
  if (node.type !== 'text') {
    return []
  }
  const from = node.position!.start.offset!
  const source = text.slice(from, node.position!.end.offset!)
  return [...source.matchAll(LITERAL_MARKUP)]
    .filter((match) => match[0].length === 1)
    .map((match) => ({ from: from + match.index, to: from + match.index, insert: '\\' }))
}

const STYLED = new Set(['strong', 'emphasis', 'delete', 'inlineCode'])

/** The selection grown over the markers of every style whose text it covers whole: double-clicking a
 *  bold word selects the word, without its stars. */
function withMarkers(
  text: string,
  nodes: readonly Nodes[],
  start: number,
  end: number
): [number, number] {
  for (let grown = start < end; grown;) {
    grown = false
    for (const { type, position } of nodes) {
      const [from, to] = [position!.start.offset!, position!.end.offset!]
      const markers = (part: string) => /^[*_~` ]*$/.test(part)
      if (
        STYLED.has(type) &&
        (from < start || to > end) &&
        from <= start &&
        to >= end &&
        markers(text.slice(from, start)) &&
        markers(text.slice(end, to))
      ) {
        ;[start, end, grown] = [from, to, true]
      }
    }
  }
  return [start, end]
}

/**
 * Removes the markers of the inline styles wholly inside the selection. Code blocks, escapes,
 * pills and anything else the parser does not read as formatting stay as they are. What is left
 * is escaped as far as it takes to show the same text; failing that, nothing changes.
 */
export function clearInlineEdit(
  text: string,
  selectionStart: number,
  selectionEnd: number,
  pills: readonly TextRange[]
): MarkdownFormatEdit {
  const nodes = markdownNodes(text)
  const [start, end] = withMarkers(text, nodes, selectionStart, selectionEnd)
  const tables = nodes.filter(({ type }) => type === 'table')
  const selected = nodes.filter(
    ({ position }) => position!.start.offset! >= start && position!.end.offset! <= end
  )
  const before = visibleText(text)
  for (const full of [false, true]) {
    const removed = selected
      .flatMap((node) => removals(node, text, tables, full))
      .concat(full ? selected.flatMap((node) => literalEscapes(node, text)) : [])
      // A pill's token can read as markdown, as a bot mention's link does.
      .filter(({ from, to }) => !pills.some((pill) => from < pill.to && to > pill.from))
    const escapes = nodes
      .filter(({ type }) => type === 'paragraph')
      .flatMap((paragraph) => blockEscapes(text, paragraph, removed))
    // Keyed by range, so a character both passes would escape gets one backslash.
    const unique = new Map(
      [...removed, ...escapes].map((change) => [`${change.from}:${change.to}`, change])
    )
    const changes = [...unique.values()].sort((a, b) => a.from - b.from || a.to - b.to)
    let cleared = ''
    let copied = start
    for (const change of changes) {
      cleared += text.slice(copied, change.from) + change.insert
      copied = change.to
    }
    cleared += text.slice(copied, end)
    if (visibleText(text.slice(0, start) + cleared + text.slice(end)) === before) {
      return edit(start, end, cleared, start, start + cleared.length)
    }
  }
  return edit(selectionStart, selectionStart, '', selectionStart, selectionEnd)
}
