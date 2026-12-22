// Rewrites the Markdown Lark refuses a whole card over: images it does not host and a sixth table.
import type { Nodes } from 'mdast'
import { loadMarkdownParser } from '../../shared/markdown/blank-markdown'
import { LARK_CARD_MAX_BYTES } from './lark-progress-cards'

const LARK_CARD_MAX_TABLES = 5

function mayNeedRewrite(markdown: string): boolean {
  const maybeTables = markdown
    .split('\n')
    .filter((line) => line.includes('|') && line.includes('-'))
  return markdown.includes('![') || maybeTables.length > LARK_CARD_MAX_TABLES
}

/** Images as links and tables after the fifth as code; `message` names whom a tag in a table means. */
export async function larkCardMarkdown(markdown: string, message = ''): Promise<string> {
  // Twice the limit never fits a card, and parsing it could block the app; its shorter preview is rewritten.
  if (markdown.length > 2 * LARK_CARD_MAX_BYTES || !mayNeedRewrite(markdown)) {
    return markdown
  }
  const parts: string[] = []
  let cursor = 0
  let tables = 0
  const visit = (node: Nodes, inLink: boolean): void => {
    const start = node.position?.start.offset ?? 0
    const end = node.position?.end.offset ?? 0
    const raw = markdown.slice(start, end)
    const replaceWith = (text: string): void => {
      parts.push(markdown.slice(cursor, start), text)
      cursor = end
    }
    if (node.type === 'image') {
      const labelEnd = raw.lastIndexOf('](')
      const label = raw.slice(2, labelEnd) || node.url
      replaceWith(inLink ? label : `[${label}${raw.slice(labelEnd)}`)
    } else if (node.type === 'table' && ++tables > LARK_CARD_MAX_TABLES) {
      const lineStart = markdown.lastIndexOf('\n', start - 1) + 1
      // Keeps the fence inside the quote or list item the table is in.
      const indent = markdown.slice(lineStart, start).replace(/[^>\s]/g, ' ')
      // Code shows a tag as written, so the name stands in for it.
      const named = raw.replace(/<at id=(\w+)><\/at>/g, (tag, id: string) => {
        const name = message.split(`<at user_id="${id}">`)[1]?.split('<')[0]
        return name ? `@${name}` : tag
      })
      replaceWith(`\`\`\`\n${indent}${named}\n${indent}\`\`\``)
    } else if ('children' in node) {
      node.children.forEach((child) => visit(child, inLink || node.type === 'link'))
    }
  }
  try {
    visit((await loadMarkdownParser()).parse(markdown), false)
  } catch (error) {
    // Such as thousands of nested quotes: the reply must still go out.
    console.warn(
      '[lark-bridge] could not rewrite the reply for a card; sending it as written',
      error
    )
    return markdown
  }
  return parts.join('') + markdown.slice(cursor)
}
