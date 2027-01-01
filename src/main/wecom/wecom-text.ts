// Markdown chunking and text cleanup for WeCom Smart Bot long-connection messages.
import { WECOM_MAX_CONTENT_BYTES } from '#shared/connector-bot-wecom-contract'

const chunkText = (text: string, maxBytes: number): string => {
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) {
    return text
  }
  let lo = 0
  let hi = Math.min(text.length, maxBytes)
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (Buffer.byteLength(text.slice(0, mid), 'utf8') <= maxBytes) {
      lo = mid
    } else {
      hi = mid - 1
    }
  }
  let out = text.slice(0, lo)
  const last = out.charCodeAt(out.length - 1)
  if (last >= 0xd800 && last <= 0xdbff) {
    out = out.slice(0, -1)
  }
  return out
}

/** Splits markdown into UTF-8-safe pieces, preferring paragraph/line boundaries well inside a chunk. */
export function chunkWeComMarkdown(text: string, maxBytes = WECOM_MAX_CONTENT_BYTES): string[] {
  const clean = text.replace(/\r\n/g, '\n')
  if (!clean) {
    return []
  }
  const limit = Math.max(1, maxBytes)
  const chunks: string[] = []
  let rest = clean
  while (Buffer.byteLength(rest, 'utf8') > limit) {
    const hard = chunkText(rest, limit)
    if (!hard) {
      break
    }
    let cut = hard.length
    const minSoft = Math.max(1, Math.floor(hard.length * 0.25))
    const para = hard.lastIndexOf('\n\n')
    const line = hard.lastIndexOf('\n')
    if (para >= minSoft) {
      cut = para
    } else if (line >= minSoft) {
      cut = line
    }
    const piece = rest.slice(0, cut).replace(/\n+$/u, '')
    chunks.push(piece || chunkText(hard, limit))
    rest = rest.slice(piece ? cut : hard.length).replace(/^\n+/u, '')
  }
  if (rest) {
    chunks.push(rest)
  }
  return chunks.filter((piece) => piece.trim().length > 0)
}

/** Strips a leading `@bot ` mention in group messages only; WeCom pushes group messages when @-mentioned. */
export function stripWeComGroupMention(text: string | null, kind: 'dm' | 'group'): string {
  const raw = (text ?? '').trim()
  if (kind !== 'group' || !raw.startsWith('@')) {
    return raw
  }
  const match = /^@[^\s]+\s+([\s\S]*)$/u.exec(raw)
  return match ? (match[1] ?? '').trim() : raw
}

export const wecomSendDelay = (ms: number): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

export function quotePrefixOf(
  quote:
    | {
        msgtype: string
        text?: { content: string }
        voice?: { content: string }
      }
    | undefined
): string | undefined {
  if (!quote) {
    return undefined
  }
  const text = quote.text?.content?.trim() || quote.voice?.content?.trim()
  if (text) {
    return `[引用]: ${text.slice(0, 2000)}`
  }
  if (quote.msgtype === 'image') {
    return '[引用: 图片]'
  }
  if (quote.msgtype === 'file') {
    return '[引用: 文件]'
  }
  return undefined
}
