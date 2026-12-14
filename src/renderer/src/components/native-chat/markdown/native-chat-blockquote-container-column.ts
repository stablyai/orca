import type { Nodes, Root } from 'mdast'
import type { VFile } from 'vfile'
import { columnAfter } from './native-chat-blockquote-copy-text'

/** The column where a quote's container starts its content, as a `<blockquote>` property. */
export const QUOTE_CONTAINER_COLUMN_PROPERTY = 'dataQuoteContainerColumn'

const LIST_MARKER = /^(?:[-+*]|\d{1,9}[.)])/
// CommonMark: one to four columns after the marker lead to the content; five or more make
// indented code, so the content then starts one column after the marker.
const MAX_LIST_CONTENT_GAP = 4
// GFM: a footnote's later lines belong to it when indented four columns.
const FOOTNOTE_CONTENT_INDENT = 4

function listItemContentColumn(source: string, offset: number): number | undefined {
  const marker = LIST_MARKER.exec(source.slice(offset))?.[0]
  if (marker === undefined) {
    return undefined
  }
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1
  const markerEnd = columnAfter(source.slice(lineStart, offset + marker.length))
  const lineEnd = source.indexOf('\n', offset)
  const rest = source.slice(offset + marker.length, lineEnd === -1 ? undefined : lineEnd)
  const gap = columnAfter(/^[ \t]*/.exec(rest)?.[0] ?? '', markerEnd) - markerEnd
  return rest.trim() !== '' && gap >= 1 && gap <= MAX_LIST_CONTENT_GAP
    ? markerEnd + gap
    : markerEnd + 1
}

function markQuotes(node: Nodes, source: string, containerColumn: number | undefined): void {
  if (node.type === 'blockquote') {
    if (containerColumn !== undefined) {
      node.data = {
        ...node.data,
        hProperties: {
          ...node.data?.hProperties,
          [QUOTE_CONTAINER_COLUMN_PROPERTY]: containerColumn
        }
      }
    }
    // A nested quote copies with its outer one, so it needs no column of its own.
    return
  }
  if (!('children' in node)) {
    return
  }
  let childColumn = containerColumn
  if (node.type === 'listItem') {
    const offset = node.position?.start.offset
    childColumn = offset === undefined ? undefined : listItemContentColumn(source, offset)
  } else if (node.type === 'footnoteDefinition') {
    childColumn =
      containerColumn === undefined ? undefined : containerColumn + FOOTNOTE_CONTENT_INDENT
  }
  for (const child of node.children) {
    markQuotes(child, source, childColumn)
  }
}

/** Records where each quote's container content starts. Quote copy needs it to tell a `>` marker
 *  from a `>` that is text on a lazy line, and the quote's own column can sit up to three past it. */
export function remarkNativeChatQuoteContainerColumn(): (tree: Root, file: VFile) => void {
  return (tree, file) => markQuotes(tree, String(file.value), 0)
}

export function readQuoteContainerColumn(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
    return undefined
  }
  const column = Number(value)
  return Number.isInteger(column) && column >= 0 ? column : undefined
}
