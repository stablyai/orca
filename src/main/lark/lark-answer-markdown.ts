// Rewrites the Markdown Lark refuses a whole card over: images it does not host and a sixth table.
import type { Nodes } from 'mdast'
import { loadMarkdownParser } from '#shared/markdown/blank-markdown'
import type { LarkMentionText } from './lark-mentions'
import { escapeCardMarkdown, LARK_CARD_MAX_BYTES } from './lark-progress-cards'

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

const PLAIN_MAX_CHARS = 1000

/** Short words without any Markdown, a link or an address: a text message shows them the same. */
export async function isShortPlainText(text: string): Promise<boolean> {
  // In a text message Lark shows words like [OK] as an emoji.
  if (!text.trim() || text.length > PLAIN_MAX_CHARS || text.includes('[')) {
    return false
  }
  const isPlain = (node: Nodes): boolean =>
    node.type === 'text'
      ? node.value === text.slice(node.position?.start.offset, node.position?.end.offset)
      : (node.type === 'root' || node.type === 'paragraph') && node.children.every(isPlain)
  return isPlain((await loadMarkdownParser()).parse(text))
}

async function quoteInlineCode(text: string, escape = (code: string) => code): Promise<string> {
  const parts: string[] = []
  let cursor = 0
  const visit = (node: Nodes, inTable: boolean): void => {
    if (node.type === 'inlineCode') {
      // A mark stands for every backtick, so what was apart can't join into a tag, heading or list.
      const code = escape(node.value.replaceAll('`', "'").replace(/[\r\n]+/g, ' '))
      const shown = inTable ? code.replaceAll('|', '\\|') : code
      parts.push(text.slice(cursor, node.position?.start.offset), `\u201c${shown}\u201d`)
      cursor = node.position?.end.offset ?? cursor
    } else if ('children' in node) {
      node.children.forEach((child) => visit(child, inTable || node.type === 'table'))
    }
  }
  visit((await loadMarkdownParser()).parse(text), false)
  return parts.join('') + text.slice(cursor)
}

const mentionTags = (text: string): string => String(text.match(/<at\b[^<>]*/gi))

/** `answer` with inline code in quotation marks; null when it has none, or would mention others. */
export async function withoutInlineCode(answer: LarkMentionText): Promise<LarkMentionText | null> {
  try {
    const markdown = await quoteInlineCode(answer.markdown, escapeCardMarkdown)
    const message = await quoteInlineCode(answer.message)
    const file = await quoteInlineCode(answer.file, escapeCardMarkdown)
    const sameMentions =
      mentionTags(`${markdown}>${message}`) === mentionTags(`${answer.markdown}>${answer.message}`)
    return markdown !== answer.markdown && sameMentions
      ? { ...answer, markdown, message, file }
      : null
  } catch {
    return null
  }
}
