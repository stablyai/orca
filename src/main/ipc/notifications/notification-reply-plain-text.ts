// List previews drop table rows and bare `*` globs. A notification is the reply, so keep both.
// Paired `__` is left in place: `__init__.py` uses the same marks as emphasis.
export function notificationReplyPlainText(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => notificationReplyPlainLine(line.trim()))
    .filter(Boolean)
    .join(' ')
}

function notificationReplyPlainLine(trimmed: string): string {
  if (!trimmed || /^(?:[-*]\s*){3,}$/.test(trimmed)) {
    return ''
  }
  const words = trimmed.startsWith('|')
    ? trimmed
        .replace(/^\||\|$/g, '')
        .split('|')
        .map((cell) => notificationReplyMarks(cell.trim()))
        .filter((cell) => cell && !/^:?-+:?$/.test(cell))
        .join(' ')
    : notificationReplyMarks(trimmed).replace(/^(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '')
  return words.trim()
}

function notificationReplyMarks(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+/g, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
}
