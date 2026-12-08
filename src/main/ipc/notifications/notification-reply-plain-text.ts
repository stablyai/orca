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

function isTableDelimiter(trimmed: string): boolean {
  if (!trimmed.includes('|')) {
    return false
  }
  const cells = trimmed
    .split('|')
    .map((cell) => cell.trim())
    .filter(Boolean)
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
  return trimmed
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((cell) => notificationReplyMarks(cell.trim()))
    .filter((cell) => cell && !/^:?-+:?$/.test(cell))
    .join(' ')
    .trim()
}

function notificationReplyMarks(text: string): string {
  return (
    text
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`+/g, '')
      // Two `**/` globs must not pair as one emphasis span.
      .replace(/\*\*(?![*/])((?:(?!\*\*).)+?)\*\*/g, '$1')
  )
}
