export function escapeTablePipes(value: string): string {
  const result: string[] = []
  let slashes = 0
  for (const char of value) {
    if (char === '|' && slashes % 2 === 0) {
      result.push('\\')
    }
    result.push(char)
    slashes = char === '\\' ? slashes + 1 : 0
  }
  return result.join('')
}

export function formatMarkdownTable(rows: string[][]): string {
  const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0)
  if (columnCount === 0) {
    return ''
  }
  const formatRow = (cells: string[]): string => {
    const padded = Array.from({ length: columnCount }, (_, index) => {
      const value = cells[index] ?? ''
      return value ? ` ${value} ` : ' '
    })
    return `|${padded.join('|')}|`
  }
  const [header, ...body] = rows
  const delimiter = `| ${Array.from({ length: columnCount }, () => '-').join(' | ')} |`
  return [formatRow(header), delimiter, ...body.map(formatRow)].join('\n')
}
