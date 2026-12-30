export const BLOCK_LINE = /^\s*(?:$|>|#{1,6}(?:\s|$)|[-*+]\s|\d+[.)]\s)/
export const DIVIDER_LINE = /^\s*([-*_])(?:[ \t]*\1){2,}[ \t]*$/

export function parseTableRow(line: string): string[] {
  const trimmed = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

export function isTableDelimiterRow(headerLine: string, line: string): boolean {
  const cells = parseTableRow(line)
  // Why: GFM only starts a table when the delimiter row has as many cells as the header.
  return (
    cells.length >= 2 &&
    cells.every((cell) => /^:?-+:?$/.test(cell)) &&
    cells.length === parseTableRow(headerLine).length
  )
}
