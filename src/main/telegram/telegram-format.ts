// Markdown -> Telegram HTML converter, phone-friendly table cards, and balanced 4,096-char chunker.
import { readFencedCodeBlock, replaceInlineCodeSpans } from './telegram-markdown-code'

export const TELEGRAM_MAX_MESSAGE_CHARS = 4096
export const TELEGRAM_MAX_CAPTION_CHARS = 1024
export const TELEGRAM_REPLY_DOCUMENT_THRESHOLD_BYTES = 12 * 1024
export const TELEGRAM_REPLY_DOCUMENT_MAX_CHUNKS = 3

const SAFE_LINK_PROTOCOL = /^(?:https?:|tg:)/i

export function escapeTelegramHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttr(url: string): string {
  return escapeTelegramHtml(url).replace(/"/g, '&quot;')
}

function findLinkDestinationEnd(text: string, start: number): number {
  let depth = 0
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]!
    if (ch === '\\') {
      if (i + 1 >= text.length || /[\uE000\r\n]/.test(text[i + 1]!)) {
        return -1
      }
      i += 1
    } else if (ch === '\uE000' || /\s/.test(ch)) {
      return -1
    } else if (ch === '(') {
      depth += 1
    } else if (ch === ')') {
      if (depth === 0) {
        return i
      }
      depth -= 1
    }
  }
  return -1
}

function formatInlineMarkdown(raw: string): string {
  const codePlaceholders: string[] = []
  let text = replaceInlineCodeSpans(raw, (code) => {
    const idx = codePlaceholders.length
    codePlaceholders.push(`<code>${escapeTelegramHtml(code)}</code>`)
    return `\uE000CODE${idx}\uE001`
  })
  const linkPlaceholders: string[] = []
  const linkStartRe = /\[([^\]]+)\]\(/g
  let out = ''
  let cursor = 0
  for (let m = linkStartRe.exec(text); m !== null; m = linkStartRe.exec(text)) {
    const destStart = m.index + m[0].length
    const destEnd = findLinkDestinationEnd(text, destStart)
    if (destEnd <= destStart) {
      linkStartRe.lastIndex = destStart
      continue
    }
    const label = m[1]!
    const url = text.slice(destStart, destEnd).replace(/\\(.)/g, '$1')
    out += text.slice(cursor, m.index)
    out += SAFE_LINK_PROTOCOL.test(url)
      ? `\uE000LINK${linkPlaceholders.push(`<a href="${escapeAttr(url)}">${formatInlineEmphasis(label)}</a>`) - 1}\uE001`
      : `${label} (${url})`
    cursor = destEnd + 1
    linkStartRe.lastIndex = cursor
  }
  text = cursor > 0 ? out + text.slice(cursor) : text
  text = formatInlineEmphasis(text)
  text = text.replace(
    /\uE000LINK(\d+)\uE001/g,
    (_m, i: string) => linkPlaceholders[Number(i)] ?? ''
  )
  text = text.replace(
    /\uE000CODE(\d+)\uE001/g,
    (_m, i: string) => codePlaceholders[Number(i)] ?? ''
  )
  return text
}

function formatInlineEmphasis(raw: string): string {
  let out = escapeTelegramHtml(raw)
  out = out.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
  out = out.replace(/~~(.+?)~~/g, '<s>$1</s>')
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
  out = out.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g, '$1<i>$2</i>')
  return out
}

function parseTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  return trimmed.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, '|'))
}

function isTableSeparatorLine(line: string): boolean {
  const cells = parseTableRow(line)
  return cells.length >= 2 && cells.every((cell) => /^:?-{3,}:?$/.test(cell))
}

function formatTableAsCards(headerLine: string, bodyLines: readonly string[]): string {
  const headers = parseTableRow(headerLine)
  const cards: string[] = []
  for (const rowLine of bodyLines) {
    const cells = parseTableRow(rowLine)
    const lines: string[] = []
    for (let i = 0; i < headers.length; i += 1) {
      const value = cells[i] ?? ''
      if (!value) {
        continue
      }
      const key = headers[i] ?? ''
      const formatted = formatInlineMarkdown(value)
      lines.push(
        i === 0
          ? `• <b>${formatted}</b>`
          : key
            ? `  ${escapeTelegramHtml(key)}: ${formatted}`
            : `  ${formatted}`
      )
    }
    if (lines.length > 0) {
      cards.push(lines.join('\n'))
    }
  }
  return cards.join('\n\n')
}

export function markdownToTelegramHtml(markdown: string): string {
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
    if (line.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1] ?? '')) {
      const bodyLines: string[] = []
      let j = i + 2
      while (j < lines.length && (lines[j] ?? '').includes('|') && (lines[j] ?? '').trim() !== '') {
        bodyLines.push(lines[j] ?? '')
        j += 1
      }
      blocks.push(formatTableAsCards(line, bodyLines))
      i = j
      continue
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? '')) {
        quoteLines.push(formatInlineMarkdown((lines[i] ?? '').replace(/^\s*>\s?/, '')))
        i += 1
      }
      blocks.push(`<blockquote>${quoteLines.join('\n')}</blockquote>`)
      continue
    }
    const heading = /^#{1,6}\s+(.+)$/.exec(line)
    if (heading) {
      blocks.push(`<b>${formatInlineMarkdown(heading[1] ?? '')}</b>`)
      i += 1
      continue
    }
    const bullet = /^(\s*)[-*]\s+(.+)$/.exec(line)
    if (bullet) {
      const indent = ' '.repeat(Math.min((bullet[1] ?? '').length, 4))
      blocks.push(`${indent}• ${formatInlineMarkdown(bullet[2] ?? '')}`)
      i += 1
      continue
    }
    blocks.push(formatInlineMarkdown(line))
    i += 1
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
  const minSplit = Math.floor(maxLen * 0.4)
  let cut = text.lastIndexOf('\n\n', maxLen)
  if (cut < minSplit) {
    cut = text.lastIndexOf('\n', maxLen)
  }
  if (cut < minSplit) {
    cut = text.lastIndexOf(' ', maxLen)
  }
  if (cut < minSplit) {
    cut = maxLen
  }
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

export function shouldAttachReplyDocument(markdown: string, chunks: readonly string[]): boolean {
  return (
    Buffer.byteLength(markdown, 'utf8') > TELEGRAM_REPLY_DOCUMENT_THRESHOLD_BYTES ||
    chunks.length > TELEGRAM_REPLY_DOCUMENT_MAX_CHUNKS
  )
}

export function buildReplyDocumentSummary(markdown: string, maxChars = 600): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, '[code block]')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= maxChars) {
    return plain
  }
  const cut = plain.slice(0, Math.max(0, maxChars - 1)).replace(/[\uD800-\uDBFF]$/, '')
  return `${cut.trimEnd()}…`
}
