import MarkdownIt from 'markdown-it'

const blockMarkdown = new MarkdownIt({ html: true }).disable([
  'inline',
  'linkify',
  'replacements',
  'smartquotes',
  'text_join'
])

// Make only paragraph continuations explicit; fences, HTML and reference definitions cannot be lazy.
export function explicitQuoteLines(markdown: string): string[] {
  const lines = markdown.split('\n')
  if (!/^ {0,3}>/m.test(markdown)) {
    return lines
  }
  let quoteDepth = 0
  let listDepth = 0
  for (const token of blockMarkdown.parse(markdown, {})) {
    if (token.type === 'list_item_open') {
      listDepth += 1
    } else if (token.type === 'list_item_close') {
      listDepth -= 1
    } else if (token.type === 'blockquote_open' && listDepth === 0) {
      quoteDepth += 1
    } else if (token.type === 'blockquote_close' && listDepth === 0) {
      quoteDepth -= 1
    } else if (token.type === 'paragraph_open' && quoteDepth > 0 && token.map) {
      // Explicitly quoted runs also carry the editor's literal block syntax; leave those untouched.
      if (lines.slice(token.map[0], token.map[1]).every((line) => /^ {0,3}>/.test(line))) {
        continue
      }
      for (let index = token.map[0]; index < token.map[1]; index += 1) {
        const line = lines[index] ?? ''
        const prefix = line.match(/^(?: {0,3}>[ \t]?)*/)?.[0] ?? ''
        const missing = quoteDepth - (prefix.match(/>/g)?.length ?? 0)
        if (missing > 0) {
          lines[index] = prefix + '> '.repeat(missing) + line.slice(prefix.length)
        }
      }
    }
  }
  return lines
}
