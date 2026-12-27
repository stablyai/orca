import type { Position } from 'unist'

const TAB_STOP = 4

export function columnAfter(text: string, startColumn = 0): number {
  let column = startColumn
  for (const char of text) {
    column = char === '\t' ? column + TAB_STOP - (column % TAB_STOP) : column + 1
  }
  return column
}

/** Where the line holding `offset` starts; Markdown ends a line at CRLF, CR or LF. */
export function lineStartBefore(source: string, offset: number): number {
  // One scan to the nearest ending: a lastIndexOf per ending runs to the start when one is absent.
  let start = offset
  while (start > 0 && source[start - 1] !== '\n' && source[start - 1] !== '\r') {
    start--
  }
  return start
}

// CommonMark: up to three columns of indent may sit before `>`. With four or more, the line
// is a lazy continuation and its `>` is text, so the line stays as written.
const MAX_MARKER_INDENT = 3

// CommonMark: the marker takes `>` and one column after it; the rest of a tab stays content.
function withoutQuoteMarker(line: string, lineColumn: number, containerColumn: number): string {
  const marker = /^[ \t]*>/.exec(line)?.[0]
  if (
    marker === undefined ||
    columnAfter(marker.slice(0, -1), lineColumn) - containerColumn > MAX_MARKER_INDENT
  ) {
    return line
  }
  const rest = line.slice(marker.length)
  if (rest.startsWith('\t')) {
    const tabWidth = TAB_STOP - (columnAfter(marker, lineColumn) % TAB_STOP)
    return ' '.repeat(tabWidth - 1) + rest.slice(1)
  }
  return rest.startsWith(' ') ? rest.slice(1) : rest
}

/** A quote's Markdown without its `>` markers, as "Copy message" copies Markdown. */
export function nativeChatBlockquoteCopyText(
  source: string,
  position: Position | undefined,
  /** Where the quote's container starts its content (see remarkNativeChatQuoteContainerColumn). */
  knownContainerColumn?: number
): string {
  const start = position?.start.offset
  const end = position?.end.offset
  if (start === undefined || end === undefined) {
    return ''
  }
  const firstLineColumn = columnAfter(source.slice(lineStartBefore(source, start), start))
  // Without a known column: a quote that opens its block sits at column 0, and inside a list
  // item the quote's own column is the closest bound on where the item's content starts.
  const containerColumn =
    knownContainerColumn ?? (source.slice(0, start).trim() === '' ? 0 : firstLineColumn)
  // The quote's position starts at its opening `>`, so that marker is always the quote's own,
  // even when it sits far past the container column (as after a footnote label).
  // Markdown ends a line at CRLF, CR or LF; odd entries keep each ending as written.
  return source
    .slice(start, end)
    .split(/(\r\n|\r|\n)/)
    .map((part, index) => {
      if (index % 2 === 1) {
        return part
      }
      return index === 0
        ? withoutQuoteMarker(part, firstLineColumn, firstLineColumn)
        : withoutQuoteMarker(part, 0, containerColumn)
    })
    .join('')
    .trimEnd()
}
