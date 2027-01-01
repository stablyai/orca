import type MarkdownIt from 'markdown-it'
import type { Token } from '../blocks/mobile-markdown-code-nodes'
import type { MathEnv } from '../math/mobile-markdown-math'
import { showTags } from './mobile-markdown-unknown-tags'
import { unindentImages } from './mobile-markdown-html-images'
import {
  INLINE_CODE,
  LINK_LINE,
  RAW_LT,
  normalizeMobileMarkdownPreviewHtml
} from './mobile-markdown-preview-html'

// Match whole tags so a quoted '<pre>' cannot change the indentation mode.
const HTML_LAYOUT =
  /(?:^|\n) {0,3}(`{3,}|~{3,})[^\n]*|(?:^|\n)(?: {4}| {0,3}\t)[ \t]*|<br\s*\/?>[ \t]+(?=<a\s)|<\uE000[^<>\n]*\uE000>|<\/?[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi

const LITERAL_TAG = /<\/?(pre|script|style|textarea|xmp|samp)(?=[\s>])/i

// Double the marker so punctuation inside a pre cannot become a separator between links.
const PRE_LINE = LINK_LINE + LINK_LINE
const CAPTION_LINE = `${LINK_LINE}\t\t`
const MARKDOWN_BLOCK = /^(?:>|(?:#{1,6}|[-+*]|\d{1,9}[.)])(?:\s|$)|`{3}|~{3})/
// Named and empty anchors leave their indentation marker, but only a real link marks its label.
const isLinkLine = (line: string | undefined) =>
  line?.includes(LINK_LINE) &&
  ((line.includes(CAPTION_LINE) && !/<[a-z/!?]/i.test(line)) ||
    line.indexOf(LINK_LINE) < line.indexOf(`[${LINK_LINE}`)) &&
  !line.includes(PRE_LINE) &&
  !MARKDOWN_BLOCK.test(line.trimStart())

function clearMarks(text: string) {
  return text
    .replaceAll(RAW_LT, '<')
    .replaceAll(PRE_LINE, '')
    .replaceAll(CAPTION_LINE, '')
    .replaceAll(LINK_LINE, '')
}

function nextFence(fence: string, delimiter: string | undefined, line: string) {
  if (!delimiter || line.includes(PRE_LINE)) {
    return fence
  }
  if (fence) {
    return delimiter.startsWith(fence) && line.trim() === delimiter ? '' : fence
  }
  // A backtick in the info string means this is not a fence.
  return delimiter[0] === '`' && line.trimStart().includes('`', delimiter.length) ? '' : delimiter
}

function markLinkLines(html: string, env: MathEnv): string {
  let preformatted = ''
  let fence = ''
  const cellLink = /[ \t]*<br\s*\/?>[ \t]*\n(?: {4}| {0,3}\t)[ \t]*<a\s/iy
  let boundary: { end: number; isBreak: boolean } | undefined
  return html.replace(HTML_LAYOUT, (token, delimiter: string | undefined, offset: number) => {
    if (!preformatted && (fence || delimiter)) {
      fence = nextFence(fence, delimiter, token)
      return token
    }
    const tag = token[1] === '\uE000' ? showTags(token, env) : token
    const raw = tag[0] === '<' && LITERAL_TAG.exec(tag)
    if (raw && raw.index === 0) {
      const name = raw[1]!.toLowerCase()
      if (!preformatted && tag[1] !== '/') {
        preformatted = name
        return token + PRE_LINE
      }
      if (tag[1] === '/' && name === preformatted) {
        preformatted = ''
      }
    }
    if (preformatted) {
      return token[0] === '<' || delimiter ? token : token + PRE_LINE
    }
    if (token[0] === '<') {
      boundary = /^<(?:br|t[dh])\b/i.test(token)
        ? { end: offset + token.length, isBreak: /^<br/i.test(token) }
        : undefined
      return token.trimEnd() === token ? token : token + LINK_LINE
    }
    const start = offset + token.length
    const end = html.indexOf('\n', start)
    const line = html.slice(start, end === -1 ? html.length : end)
    const previous = boundary && !html.slice(boundary.end, offset).trim() ? boundary : undefined
    boundary = undefined
    cellLink.lastIndex = end + 1
    if (LITERAL_TAG.test(line)) {
      return token
    }
    if (previous && !previous.isBreak && end !== -1 && cellLink.test(html)) {
      return token + CAPTION_LINE
    }
    if (
      /^(?:[•·|][ \t]*)?(?:<(?:strong|span|b|em|i|td|th|div)\b[^<>]*>)*<a(?:\s|$)/i.test(line) ||
      (previous?.isBreak && /^[^<]*<a(?:\s|$)/i.test(line))
    ) {
      return token + LINK_LINE
    }
    return token
  })
}

/** An HTML table, or the rest of one that a blank line cut in two. */
const TABLE = /<(?:table|t(?:head|body|foot|r|d|h))\b[\s\S]*?(?:<\/table\s*>|(?![\s\S]))/gi
/** Fences and literal elements: a table next to one, or in it, may be an example. */
const LITERAL_PIECE = /`{3}|~{3}|<(?:pre|script|style|textarea|xmp|samp)\b/i
/** Inline code, and text that shows only in code (an escaped tag, `C:\_x`, `__init__.py`, `[1]: note`):
 *  a table that holds one is left as it is. */
const LITERAL_TABLE = /[`\\]|&lt;[a-z/!?]|\]:|[\s>("'/]__/i
/** In a table, in this order: a list, a link, inline code, a tag or indentation before text that
 *  Markdown would take for a mark (`-`, `# 5`, `> 9`), and a line's indentation. */
const TABLE_LAYOUT =
  /^([ \t]*)(?:[-+*]|\d{1,9}[.)])[ \t].*(?:\n[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t].*|\n[ \t]+[^\s<].*)*|(<a\s(?:(?!<\/?a\b)[\s\S])*)(?=<\/a\s*>)|<(code|kbd|tt)\b(?:(?!<\/?\3\b)[\s\S])*<\/\3\s*>|(<(?!code\b|kbd\b|tt\b)[^<>]*>(?:\s|&nbsp;)*(?=[-=*_+#~]+(?:\s|&nbsp;)*<|[-+*]+[ \t][^\n<]*<|#{1,6}\s|&gt;|>)|^[ \t]+(?=#{1,6}\s|[-=*_]+[ \t]*(?:$|<)|&gt;))|^[ \t]+/gim

function withoutTableLayout(table: string): string {
  return table.replace(
    TABLE_LAYOUT,
    (match, indent?: string, link?: string, code?: string, mark?: string) => {
      if (indent !== undefined) {
        return match.replace(new RegExp(`^[ \\t]{0,${indent.length}}`, 'gm'), '')
      }
      if (link) {
        // A line break in a link's HTML is a space; as Markdown, a blank line would end the link.
        return link.replace(/\s+/g, (space) => (space.includes('\n') ? ' ' : space))
      }
      if (code) {
        return match
      }
      return mark ? `${mark.replace(/^[ \t]+/gm, '')}\\` : ''
    }
  )
}

/** Per document: reading more table HTML twice could take over a frame. */
const MAX_TABLE_CHARS = 20_480

/** A piece's HTML as Markdown. A table whose indentation would read as code is read without it. */
export function normalizeHtmlPiece(
  html: string,
  reflow: boolean,
  markdown: MarkdownIt,
  env: MathEnv
): string {
  if (!reflow || LITERAL_PIECE.test(html)) {
    return normalizeLinkLines(html, reflow, markdown, env)
  }
  const flat = html.replace(TABLE, (table) => {
    const tableChars = (env.tableChars ?? 0) + table.length
    if (tableChars > MAX_TABLE_CHARS || LITERAL_TABLE.test(table)) {
      return table
    }
    env.tableChars = tableChars
    const blocks: Token[] = []
    const text = normalizeLinkLines(table, reflow, markdown, env)
    markdown.block.parse(text, markdown, { chatMath: env.chatMath }, blocks)
    return blocks.some((block) => block.type === 'code_block') ? withoutTableLayout(table) : table
  })
  return normalizeLinkLines(flat, reflow, markdown, env)
}

// Reflow only indented code made from layout whitespace. Lists, fences and pre remain untouched.
function normalizeLinkLines(
  html: string,
  reflow: boolean,
  markdown: MarkdownIt,
  env: MathEnv
): string {
  const mark =
    reflow && /<a\s/i.test(html) && !html.includes(LINK_LINE)
      ? (s: string) => markLinkLines(s, env)
      : undefined
  const text = unindentImages(normalizeMobileMarkdownPreviewHtml(html, mark))
  if (!mark || !text.includes(LINK_LINE)) {
    return mark ? text.replaceAll(RAW_LT, '<') : text
  }
  const plain = clearMarks(text).replaceAll('\r', ' ')
  const blocks: Token[] = []
  markdown.block.parse(plain, markdown, { chatMath: env.chatMath }, blocks)
  const lines = text.split('\n')
  for (const block of blocks) {
    if (block.type !== 'code_block' || block.level || !block.map) {
      continue
    }
    let afterLink = false
    let fence = ''
    for (let row = block.map[0]; row < block.map[1]; row++) {
      const line = lines[row] ?? ''
      // An indented example can contain its own literal fences.
      fence = nextFence(fence, /^[ \t]*(`{3,}|~{3,})/.exec(line)?.[1], line)
      if (!fence && isLinkLine(line)) {
        // Markdown decodes prose entities, but code spans need the literal character.
        lines[row] = line
          .trimStart()
          .replace(/\r{2,}/g, '\r')
          .replace(INLINE_CODE, (span) => span.replaceAll(RAW_LT, '<'))
          .replaceAll(RAW_LT, '&lt;')
        // A preceding table can swallow the first link row and discard extra cells.
        if (row === block.map[0] && lines[row - 1]?.trim()) {
          lines[row] = `\n${lines[row]}`
        }
        afterLink = true
      } else if (afterLink) {
        afterLink = false
        // Keep a separator between links, but preserve a following example as code.
        const separator =
          !fence &&
          !line.includes(PRE_LINE) &&
          isLinkLine(lines[row + 1]) &&
          /^[\s\p{P}\p{S}]*$/u.test(markdown.utils.unescapeAll(line))
        if (line.trim() && !separator) {
          lines[row] = `\n${line}`
        }
      }
    }
    if (afterLink) {
      lines[block.map[1] - 1] += '\n'
    }
  }
  return clearMarks(lines.join('\n')).replaceAll('\r', '\n')
}
