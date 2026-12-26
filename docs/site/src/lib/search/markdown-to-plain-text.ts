const LITERAL_TOKEN_PATTERN = /\0(\d+)\0/g

export function markdownToPlainText(value: string): string {
  // Escaped characters and code spans are set aside so later steps can't treat them as markup.
  const literals: string[] = []
  return value
    .replace(
      /\\([\\`*_[\]{}()#+.!_<>~|&-])|(`+)([\s\S]*?)\2/g,
      (_match, escaped: string | undefined, _ticks, code: string) => {
        literals.push(escaped ?? code)
        return `\0${literals.length - 1}\0`
      }
    )
    .replace(/!?\[([^\]]*)\]\((?:\\[\s\S]|[^)\\])*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w])\*([^\s*](?:[^*]*?\S)?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_([^\s_](?:[^_]*?\S)?)_(?!\w)/g, '$1$2')
    .replace(/^\s*\|?(?:\s*:?-{2,}:?\s*\|)+(?:\s*:?-{2,}:?)?\s*$/gm, '')
    .replace(/^\s*\||\|\s*$/gm, '')
    .replace(/\s*\|\s*/g, ' · ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(LITERAL_TOKEN_PATTERN, (_match, index: string) => literals[Number(index)] ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}
