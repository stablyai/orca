// List previews drop table rows and bare `*` globs. A notification is the reply, so keep both.
// Paired `__` stays: `__init__.py` uses the same marks as emphasis.
export function notificationReplyPlainText(markdown: string): string {
  const lines = markdown.split('\n').map((line) => line.trim())
  const tableRows = notificationReplyTableRows(lines)
  return lines
    .map((line, index) =>
      tableRows.has(index) ? notificationReplyTableLine(line) : notificationReplyPlainLine(line)
    )
    .filter(Boolean)
    .join(' ')
}

function notificationReplyTableRows(lines: string[]): Set<number> {
  const rows = new Set<number>()
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].startsWith('|')) {
      rows.add(index)
    }
  }
  for (let index = 0; index < lines.length; index += 1) {
    if (!isTableDelimiter(lines[index])) {
      continue
    }
    rows.add(index)
    if (index > 0 && lines[index - 1].includes('|')) {
      rows.add(index - 1)
    }
    for (let body = index + 1; body < lines.length && lines[body].includes('|'); body += 1) {
      rows.add(body)
    }
  }
  return rows
}

function notificationReplyTableCells(trimmed: string): string[] {
  let body = trimmed
  if (body.startsWith('|')) {
    body = body.slice(1)
  }
  if (body.endsWith('|') && !body.endsWith('\\|')) {
    body = body.slice(0, -1)
  }
  const cells: string[] = []
  let current = ''
  for (let index = 0; index < body.length; index += 1) {
    if (body[index] === '\\' && body[index + 1] === '|') {
      current += '|'
      index += 1
      continue
    }
    if (body[index] === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += body[index]
  }
  cells.push(current.trim())
  return cells
}

function isTableDelimiter(trimmed: string): boolean {
  if (!trimmed.includes('|')) {
    return false
  }
  const cells = notificationReplyTableCells(trimmed).filter(Boolean)
  // A separator row is only hyphens, so a dash next to a word stays a cell.
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))
}

function notificationReplyPlainLine(trimmed: string): string {
  if (!trimmed || /^(?:[-*]\s*){3,}$/.test(trimmed)) {
    return ''
  }
  return notificationReplyMarks(trimmed)
    .replace(/^(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '')
    .trim()
}

function notificationReplyTableLine(trimmed: string): string {
  if (isTableDelimiter(trimmed)) {
    return ''
  }
  return notificationReplyTableCells(trimmed)
    .map((cell) => notificationReplyMarks(cell))
    .filter(Boolean)
    .join(' ')
    .trim()
}

function notificationReplyMarks(text: string): string {
  return (
    text
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`+/g, '')
      // Closing `**` must follow a non-space. A glob `**` sits against `/` or `*`; one interior `*` stays.
      .replace(/(?<![/*])\*\*((?:[^*]|\*(?!\*))+)(?<!\s)\*\*(?![/*])/g, '$1')
  )
}
