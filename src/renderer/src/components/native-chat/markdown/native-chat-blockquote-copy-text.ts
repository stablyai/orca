import type { Position } from 'unist'

const TAB_STOP = 4

function columnAfter(text: string, startColumn = 0): number {
  let column = startColumn
  for (const char of text) {
    column = char === '\t' ? column + TAB_STOP - (column % TAB_STOP) : column + 1
  }
  return column
}

// CommonMark: the marker takes `>` and one column after it; the rest of a tab stays content.
function withoutQuoteMarker(line: string, lineColumn: number): string {
  const marker = /^[ \t]*>/.exec(line)?.[0]
  if (marker === undefined) {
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
  position: Position | undefined
): string {
  const start = position?.start.offset
  const end = position?.end.offset
  if (start === undefined || end === undefined) {
    return ''
  }
  const firstLineColumn = columnAfter(source.slice(source.lastIndexOf('\n', start - 1) + 1, start))
  return source
    .slice(start, end)
    .split('\n')
    .map((line, index) => withoutQuoteMarker(line, index === 0 ? firstLineColumn : 0))
    .join('\n')
    .trimEnd()
}
