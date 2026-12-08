// List previews drop table rows and bare `*` globs. A notification is the reply, so keep both.
export function notificationReplyPlainText(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      if (!trimmed || /^([-*_])\1{2,}$/.test(trimmed)) {
        return ''
      }
      if (trimmed.startsWith('|')) {
        return trimmed
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(' ')
      }
      return trimmed
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/`+|\*\*|__/g, '')
        .replace(/^(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '')
    })
    .filter(Boolean)
    .join(' ')
}
