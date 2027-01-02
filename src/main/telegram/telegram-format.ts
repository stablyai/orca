// Markdown -> Telegram HTML converter, phone-friendly table cards, and balanced 4,096-char chunker.
import { replaceInlineCodeSpans } from '../../shared/markdown/markdown-inline-code-spans'
import { nestEmphasisTags } from './telegram-emphasis-nesting'
import { findTextBreak } from '../local-connectors/text-break'
import { readFencedCodeBlock } from './telegram-markdown-code'
import {
  decodeMarkdownAddress,
  holdCharacterReferences,
  holdMarkdownEscapes,
  releaseMarkdownEscapes
} from './telegram-markdown-escapes'
import { replaceInlineLinks } from '../../shared/markdown/markdown-inline-links'
import { markdownPlainText } from '#shared/markdown/markdown-plain-text'
import { GLOB_DOUBLE_STAR_PATTERN } from '../../shared/markdown/markdown-glob-stars'

export const TELEGRAM_MAX_MESSAGE_CHARS = 4096
const REPLY_SUMMARY_SCAN_CHARS = 16 * 1024
export const TELEGRAM_MAX_CAPTION_CHARS = 1024
export const TELEGRAM_REPLY_DOCUMENT_THRESHOLD_BYTES = 12 * 1024
export const TELEGRAM_REPLY_DOCUMENT_MAX_CHUNKS = 3

/** `plain` is for an app that draws no Markdown and gets this as bare text. */
type ReplyLayout = 'telegram' | 'plain'

const SAFE_SCHEME = '(?:https?:|mailto:|tg:)'
const SAFE_LINK_PROTOCOL = new RegExp(`^${SAFE_SCHEME}`, 'i')
// `[![CI](badge.svg)](run)`: a linked image, whose alt text is the link's words where images can't show.
// An outer link that is escaped, titled or not one Telegram can open stays text, so its image keeps a
// link of its own.
const LINKED_IMAGE = String.raw`(?<!\\)\[!\[([^[\]\n]+)\]\([^()\s]+(?:\s+"[^"\n]*")?\)\]\(`
const LINKED_IMAGE_OPEN = new RegExp(String.raw`${LINKED_IMAGE}(?=<?${SAFE_SCHEME}[^\s)]+\))`, 'gi')
// `<https://a.example>`: an address the apps link by themselves. Text touching it on either side would
// join the address, so there the brackets stay.
const AUTOLINK =
  /<(?<=(?:^|\s|<br\s*\/?>)[*_~(["']*<)(https?:\/\/[^\s<>\uE000]+)>(?=[*_~.,;:!?)\]"']*(?:\s|$))/gi
const CODE_PLACEHOLDER = /\uE000CODE(\d+)\uE001/g
// Why: `**` that would open bold in math (`2**10`, `x**2`) is text; a closer beside a digit still
// closes (`**1**st`).
const MATH_STARS = String.raw`(?<=\d)\*\*(?=[A-Za-z0-9])|(?<=[A-Za-z])\*\*(?=\d)`
const BOLD = new RegExp(
  String.raw`(?!${GLOB_DOUBLE_STAR_PATTERN}|${MATH_STARS})\*\*(?=[^\s*])((?:${GLOB_DOUBLE_STAR_PATTERN}|(?!\*\*).)+)(?<=\S)(?!${GLOB_DOUBLE_STAR_PATTERN})\*\*`,
  'gs'
)
const ADDRESS = String.raw`:\/\/(?:[^\s<>"\u201C\u201D\u201E\u00AB\u00BB\u300C\u300D\u300E\u300F\u300A\u300B\u3010\u3011\uFF08\uFF09\uFF0C\u3002\u3001\uFF1B\uFF01\uFF1F\u2026\u2014\u2013]|[\u2014\u2013](?![*_]))*`
// Italics beside a quotation mark, dash or bracket: `"*Dune*"`. They hold no quotation mark and start
// and end with a letter or digit, so quoted globs (`"*.ts" or "test*"`) stay text. An address is matched
// first and whole, so nothing inside it is read as italics; nor is a bracketed file name (`src/[_draft_].ts`).
const PUNCTUATED_ITALIC = new RegExp(
  String.raw`${ADDRESS}|(?<=^|[\s(["'\u201C\u2018\u00AB\u201E\u2014\u2013\u2026\uFF08\u300C\u300E\u300A\u3010\uFF0C\u3002\u3001\uFF1A\uFF1B\uFF01\uFF1F])([*_])(?<![\w\\/][[(][*_])(?=[\p{L}\p{N}])((?:(?!\1)[^"\u201C\u201D\u201E'\u2018\u2019\u00AB\u00BB\u300C\u300D\u300E\u300F\u300A\u300B]|(?<=\p{L})['\u2019](?=\p{L})|(?=\1)(?<=[\p{L}\p{N}])_(?=[\p{L}\p{N}]))+)(?<=[\p{L}\p{N}])\1(?=$|[\s)\]"'\u201D\u2019\u00BB\u201C\u2014\u2013\-.,!?:;\u2026\uFF09\u300D\u300F\u300B\u3011\uFF0C\u3002\u3001\uFF1A\uFF1B\uFF01\uFF1F])`,
  'gu'
)
// Italics inside a Chinese, Japanese or Korean sentence, which has no spaces around them. A formula is
// built the same way, so what follows a `=`, a lone character or number, and anything across punctuation
// or a quotation mark stay text.
const CJK = String.raw`\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}`
const CJK_ITALIC = new RegExp(
  String.raw`${ADDRESS}|[=\uFF1D][^\S\n\v]*[^\s\uFF0C\u3002]*|(?<=^|[\s(\uFF08\uFF0C\uFF1A\uFF1B\uFF01\uFF1F${CJK}])\*(?!(?:.|\p{N}+)\*)(?=[\p{L}\p{N}])([^*\n"\u201C\u201D\u300A-\u300F\uFF0C\u3002\u3001\uFF1A\uFF1B\uFF01\uFF1F]+)(?<=[\p{L}\p{N}])\*(?=$|[\s).,!?:;\uFF09\uFF0C\uFF1A\uFF1B\uFF01\uFF1F${CJK}])`,
  'gu'
)

export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(url: string): string {
  return escapeTelegramHtml(url).replace(/"/g, '&quot;')
}

function formatInlineMarkdown(raw: string): string {
  const codeSpans: string[] = []
  let text = replaceInlineCodeSpans(raw, (code) => {
    const idx = codeSpans.length
    codeSpans.push(escapeTelegramHtml(code))
    return `\uE000CODE${idx}\uE001`
  })
  const linkPlaceholders: string[] = []
  text = replaceInlineLinks(
    text.replace(LINKED_IMAGE_OPEN, '[$1]('),
    (label, url) => {
      if (!SAFE_LINK_PROTOCOL.test(url)) {
        return label
      }
      const idx = linkPlaceholders.length
      // Why: Telegram takes only one of code and a link on the same text, and drops the link.
      const plainLabel = formatInlineEmphasis(label).replace(
        CODE_PLACEHOLDER,
        (_m, i: string) => codeSpans[Number(i)] ?? ''
      )
      linkPlaceholders.push(`<a href="${escapeAttr(decodeMarkdownAddress(url))}">${plainLabel}</a>`)
      return `\uE000LINK${idx}\uE001`
    },
    { includeImages: true }
  )
  text = text.replace(AUTOLINK, (_link, address: string) => {
    linkPlaceholders.push(escapeTelegramHtml(decodeMarkdownAddress(address)))
    return `\uE000LINK${linkPlaceholders.length - 1}\uE001`
  })
  text = formatInlineEmphasis(text)
  text = text.replace(
    /\uE000LINK(\d+)\uE001/g,
    (_m, i: string) => linkPlaceholders[Number(i)] ?? ''
  )
  text = text.replace(
    CODE_PLACEHOLDER,
    (_m, i: string) => `<code>${codeSpans[Number(i)] ?? ''}</code>`
  )
  return text
}

/** Also run on bold and struck text alone, where the italics of `**_note_**` touch only the marks around them. */
function formatItalics(text: string): string {
  return text
    .replace(/(^|[\s(])\*(?=\S)([^*]+)(?<=\S)\*(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
    .replace(/(^|[\s(])_(?=\S)([^_]+)(?<=\S)_(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
    .replace(PUNCTUATED_ITALIC, (match, _mark, italic?: string) =>
      italic ? `<i>${italic}</i>` : match
    )
}

function formatInlineEmphasis(raw: string): string {
  // Why: Telegram has no <br> tag; a vertical tab is whitespace that emphasis can still span.
  const lines = holdMarkdownEscapes(raw).replace(/ ?(?<!\\)<br\s*\/?> ?/gi, '\v')
  // Why after the tags: a character reference stands for text, so `<b&#114;>` is no line break.
  let out = escapeTelegramHtml(holdCharacterReferences(lines))
  // Why: CommonMark emphasis needs a delimiter that touches text, so `2 * 3 * 4` stays literal.
  out = out.replace(BOLD, (_match, text: string) => `<b>${formatItalics(text)}</b>`)
  out = out.replace(
    /~~(?=\S)((?:(?!~~).)+)(?<=\S)~~/gs,
    (_match, text: string) => `<s>${formatItalics(text)}</s>`
  )
  out = formatItalics(out)
  out = out.replace(CJK_ITALIC, (match, text?: string) => (text ? `<i>${text}</i>` : match))
  // Why: each pass above matches on its own, so their tags can overlap.
  const nested = nestEmphasisTags(out).replaceAll('\v', '\n')
  return releaseMarkdownEscapes(nested, escapeTelegramHtml)
}

function parseTableRow(line: string): string[] {
  const trimmed = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

function isTableDelimiterRow(headerLine: string, line: string): boolean {
  const cells = parseTableRow(line)
  // Why: GFM only starts a table when the delimiter row has as many cells as the header.
  return (
    cells.length >= 2 &&
    cells.every((cell) => /^:?-+:?$/.test(cell)) &&
    cells.length === parseTableRow(headerLine).length
  )
}

function formatTableAsCards(
  headerLine: string,
  bodyLines: readonly string[],
  layout: ReplyLayout
): string {
  const headers = parseTableRow(headerLine).map((header) =>
    formatInlineMarkdown(header).replaceAll('\n', ' ')
  )
  const cards: string[] = []
  for (const rowLine of bodyLines) {
    const cells = parseTableRow(rowLine)
    const lines: string[] = []
    const width = Math.max(headers.length, cells.length)
    for (let i = 0; i < width; i += 1) {
      const value = cells[i] ?? ''
      if (!value) {
        continue
      }
      // Telegram's bold sets the first cell apart; plain text needs its heading.
      const key = i > 0 || layout === 'plain' ? headers[i] : ''
      const label = key ? `${key}: ` : ''
      const formatted = formatInlineMarkdown(value).replaceAll('\n', '\n  ')
      lines.push(i === 0 ? `• <b>${label}${formatted}</b>` : `  ${label}${formatted}`)
    }
    if (lines.length > 0) {
      cards.push(lines.join('\n'))
    }
  }
  return cards.join('\n\n')
}

const BLOCK_LINE = /^\s*(?:$|>|#{1,6}(?:\s|$)|[-*+]\s|\d+[.)]\s)/
const DIVIDER_LINE = /^\s*([-*_])(?:[ \t]*\1){2,}[ \t]*$/

/** Past the last line of the paragraph at `start`: bold text, links and code can wrap across its lines. */
function paragraphEnd(lines: readonly string[], start: number): number {
  let end = start + 1
  if (DIVIDER_LINE.test(lines[start] ?? '')) {
    return end
  }
  while (
    end < lines.length &&
    !BLOCK_LINE.test(lines[end] ?? '') &&
    !DIVIDER_LINE.test(lines[end] ?? '') &&
    !readFencedCodeBlock(lines, end) &&
    !isTableDelimiterRow(lines[end] ?? '', lines[end + 1] ?? '')
  ) {
    end += 1
  }
  return end
}

/** Two spaces after `>`: other Markdown readers draw an ordinary quote, so only Telegram knows this mark. */
const FOLDED_QUOTE = /^> {2}(?!```|~~~)(?=\S)/

/** A quote's inside, formatted. Telegram allows no code block in a quote, so the quote closes around it. */
function formatQuote(quoted: string, layout: ReplyLayout, isFolded: boolean): string {
  const html = markdownToTelegramHtml(quoted, layout, true)
  if (layout === 'plain') {
    return stripTelegramHtml(html).trim() && `<blockquote>${html}</blockquote>`
  }
  const opening = isFolded ? '<blockquote expandable>' : '<blockquote>'
  return html
    .split(/(<pre>.*?<\/pre>)/s)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => (part.startsWith('<pre>') ? part : `${opening}${part}</blockquote>`))
    .join('\n')
}

export function markdownToTelegramHtml(
  markdown: string,
  layout: ReplyLayout = 'telegram',
  inQuote = false
): string {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  const blocks: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    const codeBlock = readFencedCodeBlock(lines, i)
    if (codeBlock) {
      const body = escapeTelegramHtml(codeBlock.codeLines.join('\n'))
      blocks.push(
        codeBlock.lang
          ? `<pre><code class="language-${escapeAttr(codeBlock.lang)}">${body}</code></pre>`
          : `<pre><code>${body}</code></pre>`
      )
      i = codeBlock.nextLine
      continue
    }
    const delimiterLine = lines[i + 1] ?? ''
    if (line.includes('|') && isTableDelimiterRow(line, delimiterLine)) {
      const bodyLines: string[] = []
      let j = i + 2
      while (
        (lines[j] ?? '').includes('|') &&
        !BLOCK_LINE.test(lines[j] ?? '') &&
        !readFencedCodeBlock(lines, j)
      ) {
        bodyLines.push(lines[j] ?? '')
        j += 1
      }
      // Why: cards are built from filled body cells, so a table without any keeps its own lines.
      blocks.push(
        formatTableAsCards(line, bodyLines, layout) ||
          [
            formatInlineMarkdown(line),
            escapeTelegramHtml(delimiterLine),
            ...bodyLines.map(formatInlineMarkdown)
          ].join('\n')
      )
      i = j
      continue
    }
    // Telegram has no quote inside a quote; a deeper one keeps its `>`.
    if (!inQuote && /^\s*>\s?/.test(line)) {
      const isFolded = layout === 'telegram' && FOLDED_QUOTE.test(line)
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(/^\s*>\s?/, ''))
        i += 1
      }
      const quoted = quoteLines.join('\n')
      blocks.push(formatQuote(isFolded ? quoted.slice(1) : quoted, layout, isFolded))
      continue
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push(`<b>${formatInlineMarkdown(heading[1] ?? '')}</b>`)
      i += 1
      continue
    }
    const bullet = /^(\s*)[-*+]\s+(.+)$/.exec(line)
    if (bullet) {
      const indent = ' '.repeat(Math.min((bullet[1] ?? '').length, 4))
      const end = paragraphEnd(lines, i)
      const text = [bullet[2] ?? '', ...lines.slice(i + 1, end)].join('\n')
      blocks.push(`${indent}• ${formatInlineMarkdown(text)}`)
      i = end
      continue
    }
    const end = paragraphEnd(lines, i)
    blocks.push(formatInlineMarkdown(lines.slice(i, end).join('\n')))
    i = end
  }
  return blocks.join('\n').trim()
}

type OpenTag = { name: string; openTag: string }

function scanOpenTags(html: string): OpenTag[] {
  const stack: OpenTag[] = []
  const tagRe = /<(\/?)([a-z]+)(?:\s[^>]*)?>/gi
  let match: RegExpExecArray | null
  while ((match = tagRe.exec(html)) !== null) {
    const closing = match[1] === '/'
    const name = (match[2] ?? '').toLowerCase()
    if (!closing) {
      stack.push({ name, openTag: match[0] })
    } else {
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i]?.name === name) {
          stack.splice(i, 1)
          break
        }
      }
    }
  }
  return stack
}

function closingTagsFor(stack: readonly OpenTag[]): string {
  let out = ''
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    out += `</${stack[i]!.name}>`
  }
  return out
}

function openingTagsFor(stack: readonly OpenTag[]): string {
  return stack.map((entry) => entry.openTag).join('')
}

function findSafeSplitIndex(text: string, maxLen: number): number {
  if (text.length <= maxLen) {
    return text.length
  }
  let cut = findTextBreak(text, maxLen)
  // Never split inside an HTML tag or entity.
  const lastOpenLt = text.lastIndexOf('<', cut - 1)
  const lastCloseGt = text.lastIndexOf('>', cut - 1)
  if (lastOpenLt > lastCloseGt) {
    cut = lastOpenLt
  }
  const lastAmp = text.lastIndexOf('&', cut - 1)
  const lastSemi = text.lastIndexOf(';', cut - 1)
  if (lastAmp > lastSemi && cut - lastAmp <= 10 && lastAmp > 0) {
    cut = lastAmp
  }
  // Never split a surrogate pair; 0 means an opening tag longer than the limit.
  return cut > 1 && /[\uD800-\uDBFF]/.test(text[cut - 1]!) ? cut - 1 : cut
}

function chunkPlainHtmlFallback(html: string, maxChars: number): string[] {
  const escaped = escapeTelegramHtml(stripTelegramHtml(html)).trim()
  const chunks: string[] = []
  for (let rest = escaped; rest;) {
    const end = findSafeSplitIndex(rest, maxChars) || maxChars
    chunks.push(rest.slice(0, end))
    rest = rest.slice(end)
  }
  return chunks
}

/** Splits Telegram HTML into chunks <= maxChars while balancing open tags across chunks. */
export function chunkTelegramHtml(html: string, maxChars = TELEGRAM_MAX_MESSAGE_CHARS): string[] {
  const trimmed = html.trim()
  if (!trimmed) {
    return []
  }
  if (trimmed.length <= maxChars) {
    return [trimmed]
  }
  const chunks: string[] = []
  let remaining = trimmed
  const reserve = Math.min(96, Math.floor(maxChars / 4))
  const effectiveMax = Math.max(1, maxChars - reserve)
  while (remaining.length > 0) {
    if (remaining.length <= maxChars) {
      chunks.push(remaining)
      break
    }
    const splitAt = findSafeSplitIndex(remaining, effectiveMax)
    const head = remaining.slice(0, splitAt)
    const openStack = scanOpenTags(head)
    // Trailing spaces are content inside a code block.
    const slice = openStack.some((tag) => tag.name === 'pre') ? head : head.trimEnd()
    const closing = closingTagsFor(openStack)
    const reopen = openingTagsFor(openStack)
    const tail = remaining.slice(splitAt).replace(/^\n+/, '')
    const nextRemaining = tail ? `${reopen}${tail}` : ''
    const madeProgress = nextRemaining.length < remaining.length && slice.length > reopen.length
    if (!madeProgress || slice.length + closing.length > maxChars) {
      chunks.push(...chunkPlainHtmlFallback(remaining, maxChars))
      break
    }
    chunks.push(`${slice}${closing}`)
    remaining = nextRemaining
  }
  return chunks.filter((chunk) => chunk.length > 0)
}

export function stripTelegramHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, '')
    .replace(/&(lt|gt|quot|amp);/g, (_m, e: string) =>
      e === 'lt' ? '<' : e === 'gt' ? '>' : e === 'quot' ? '"' : '&'
    )
}

/** Telegram counts a caption without its markup. */
export const fitsTelegramCaption = (html: string): boolean =>
  stripTelegramHtml(html).length <= TELEGRAM_MAX_CAPTION_CHARS

export function shouldAttachReplyDocument(markdown: string, chunks: readonly string[]): boolean {
  return (
    Buffer.byteLength(markdown, 'utf8') > TELEGRAM_REPLY_DOCUMENT_THRESHOLD_BYTES ||
    chunks.length > TELEGRAM_REPLY_DOCUMENT_MAX_CHUNKS
  )
}

export function buildReplyDocumentSummary(markdown: string, maxChars = 600): string {
  const lines = markdown.split(/\r\n?|\n/)
  const summaryLines: string[] = []
  let i = 0
  let room = REPLY_SUMMARY_SCAN_CHARS
  let isWholeSource = true
  while (i < lines.length && room > 0) {
    const codeBlock = readFencedCodeBlock(lines, i)
    const source = lines[i] ?? ''
    const line = codeBlock ? '[code block]' : source.slice(0, room)
    isWholeSource = codeBlock !== null || line.length === source.length
    summaryLines.push(line)
    room -= line.length + 1
    i = codeBlock?.nextLine ?? i + 1
  }
  isWholeSource &&= i >= lines.length
  const plain = markdownPlainText(summaryLines.join('\n'), { isWholeSource })
  if (plain.length <= maxChars && isWholeSource) {
    return plain
  }
  const cut = plain.slice(0, Math.max(0, maxChars - 1)).replace(/[\uD800-\uDBFF]$/, '')
  return `${cut.trimEnd()}…`
}
