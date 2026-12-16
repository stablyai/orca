// Why: the canonical serializer pads every table cell to its column width. Merging those padding
// deltas into a compactly written source table splices spaces into the wrong rows (`| 12|`, a
// header re-padded for a body cell). Merging against compact rows leaves untouched rows as the
// source wrote them and confines an edit to the rows it actually changed.

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const DELIMITER_ROW = /^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/
const CELL_PADDING = / {2,}\|/g

function isFenceClose(line: string, fence: string): boolean {
  const match = FENCE_OPEN.exec(line)
  return (
    match !== null &&
    match[1][0] === fence[0] &&
    match[1].length >= fence.length &&
    line.slice(match[0].length).trim() === ''
  )
}

/** Visit top-level pipe tables outside fenced code; `delimiter` is the header's delimiter row. */
function forEachTableRow(
  lines: string[],
  visit: (index: number, delimiter: boolean) => void
): void {
  let fence: string | null = null
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (fence !== null) {
      if (isFenceClose(line, fence)) {
        fence = null
      }
      continue
    }
    const fenceOpen = FENCE_OPEN.exec(line)
    if (fenceOpen) {
      fence = fenceOpen[1]
      continue
    }
    if (!line.startsWith('|') || !DELIMITER_ROW.test(lines[i + 1] ?? '')) {
      continue
    }
    let end = i + 2
    while (end < lines.length && lines[end].startsWith('|')) {
      end += 1
    }
    for (let k = i; k < end; k += 1) {
      visit(k, k === i + 1)
    }
    i = end - 1
  }
}

/** True when the source aligns its table columns, so canonical padding is its own style. */
export function hasPaddedTableRows(markdown: string): boolean {
  const lines = markdown.split('\n')
  let padded = false
  forEachTableRow(lines, (index, delimiter) => {
    padded ||= !delimiter && / {2,}\|/.test(lines[index])
  })
  return padded
}

/** Collapse canonical column padding in top-level pipe tables; other lines stay unchanged. */
export function compactCanonicalTableRows(markdown: string): string {
  const lines = markdown.split('\n')
  forEachTableRow(lines, (index, delimiter) => {
    // Canonical cell text is whitespace-collapsed, so two or more spaces before a pipe are padding.
    lines[index] = delimiter
      ? lines[index].replace(/-{3,}/g, '---')
      : lines[index].replace(CELL_PADDING, ' |')
  })
  return lines.join('\n')
}
