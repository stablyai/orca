// Lark inbound attachment adapter on the shared connector attachment pipeline.
import { FetchResponseBodyTooLargeError } from '../../shared/network/fetch-response-body'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import { replyLarkNote } from './lark-bridge-delivery'
import {
  asLarkRecord,
  asLarkString,
  isLarkPermissionPendingError,
  LarkApiError
} from './lark-http-transport'
import { ATTACHMENT_ONLY_MSG_TYPES } from './lark-message-text'
import { lookupLarkQuote, QUOTED_AUTHOR_DENIED } from './lark-quoted-attachments'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const LARK_FILE_TOO_LARGE_CODE = 234037
const LARK_FILE_DEFAULTS = {
  file: { name: 'file', kind: 'file' as const },
  audio: { name: 'audio.opus', mimeType: 'audio/ogg', kind: 'audio' as const },
  media: { name: 'video.mp4', mimeType: 'video/mp4', kind: 'video' as const }
} as const

export function listLarkMessageAttachments(
  msgType: string,
  content: string
): InboundAttachmentItem[] {
  if (msgType !== 'post' && !ATTACHMENT_ONLY_MSG_TYPES.has(msgType)) {
    return []
  }
  let parsed: Record<string, unknown> | null = null
  try {
    parsed = asLarkRecord(JSON.parse(content))
  } catch {
    parsed = null
  }
  const nodes =
    msgType === 'post' && Array.isArray(parsed?.content) ? parsed.content.flat() : [parsed]
  const items: InboundAttachmentItem[] = []
  for (const node of nodes) {
    const data = asLarkRecord(node)
    const kind = msgType === 'post' ? asLarkString(data?.tag) : msgType
    if (kind === 'image' || kind === 'img') {
      items.push({ key: asLarkString(data?.image_key) ?? '', name: 'image', kind: 'image' })
    } else if (kind === 'file' || kind === 'audio' || kind === 'media') {
      const defaults = LARK_FILE_DEFAULTS[kind]
      items.push({
        ...defaults,
        key: asLarkString(data?.file_key) ?? '',
        name: asLarkString(data?.file_name) ?? defaults.name
      })
    } else if (kind === 'sticker') {
      items.push({ key: '', name: 'sticker', kind: 'unsupported' })
    }
  }
  return items
}

export const hasLarkMessageAttachments = (msgType: string, content: string): boolean =>
  listLarkMessageAttachments(msgType, content).length > 0

function mapLarkDownloadError(error: unknown): InboundAttachmentError {
  if (error instanceof FetchResponseBodyTooLargeError) {
    return new InboundAttachmentError('too_large', error.message)
  }
  if (error instanceof LarkApiError) {
    const kind =
      error.code === LARK_FILE_TOO_LARGE_CODE || error.httpStatus === 413
        ? 'too_large'
        : error.httpStatus === 403 || isLarkPermissionPendingError(error)
          ? 'permission'
          : 'failed'
    return new InboundAttachmentError(kind, error.message)
  }
  return new InboundAttachmentError('failed')
}

export type LarkPreparedMessage = {
  text: string
  images: string[]
  /** Drops quoted files whose author lost access since download; null when nothing is left. */
  recheckQuote?: () => { text: string; images: string[] } | null
}

export async function prepareLarkInboundMessage(input: {
  client: LarkRestClient
  event: LarkInboundMessageEvent
  text: string
  agent?: string
  ensureChat?: () => Promise<unknown> | undefined
  /** Set to also read the attachments of the message this one replies to. */
  canAsk?: (openId: string) => boolean
}): Promise<LarkPreparedMessage | null> {
  const { client, event, canAsk } = input
  const quote = canAsk
    ? await lookupLarkQuote({ client, event, canAsk, list: listLarkMessageAttachments })
    : { items: [] }
  const own = listLarkMessageAttachments(event.msgType, event.content)
  const sources = new Map<InboundAttachmentItem, string>(
    quote.items.map((item) => [item, event.parentId ?? ''])
  )
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: () => [...own, ...quote.items],
      downloadAttachment: async (item, { maxBytes, signal }) => {
        try {
          const { bytes } = await client.downloadMessageResource({
            messageId: sources.get(item) ?? event.messageId,
            fileKey: item.key,
            type: item.kind === 'image' ? 'image' : 'file',
            maxBytes,
            signal
          })
          return bytes
        } catch (error) {
          throw mapLarkDownloadError(error)
        }
      }
    },
    event,
    { agent: input.agent, ensureChat: input.ensureChat }
  )
  const notice = [quote.notice, resolved.notice].filter(Boolean).join('\n')
  if (notice) {
    await replyLarkNote(client, event.messageId, notice)
  }
  const compose = (lines: string[], images: string[]) => ({
    text: formatInboundPromptWithAttachments([input.text], lines),
    images
  })
  const prepared = compose(resolved.promptLines, resolved.inlineImagePaths)
  // Nothing readable is left, so open no thread for an empty prompt; the notice already went out.
  if (!prepared.text && (own.length || quote.items.length || quote.notice)) {
    return null
  }
  const { author } = quote
  const quotedLines = resolved.promptLines.filter((line) => line.startsWith('[quoted '))
  if (!author || !canAsk || !quotedLines.length) {
    return prepared
  }
  const recheckQuote = () => {
    if (canAsk(author)) {
      return prepared
    }
    void replyLarkNote(client, event.messageId, QUOTED_AUTHOR_DENIED).catch(() => undefined)
    const kept = compose(
      resolved.promptLines.filter((line) => !quotedLines.includes(line)),
      resolved.inlineImagePaths.filter(
        (path) => !quotedLines.some((line) => line.endsWith(`saved at ${path}]`))
      )
    )
    return kept.text ? kept : null
  }
  return { ...prepared, recheckQuote }
}

/** Null when the message had attachments or a quote and nothing readable is left. */
export async function prepareLarkRoutedMessage(
  client: LarkRestClient,
  routed: LarkRoutedMessage,
  deps: {
    ensureChat: () => Promise<unknown> | undefined
    canAsk?: (appId: string, botId: string, openId: string) => boolean
  }
): Promise<LarkPreparedMessage | null> {
  const { event, text } = routed
  const hasAttachments = hasLarkMessageAttachments(event.msgType, event.content)
  // Inside a bot thread every follow-up names the thread root as its parent, so only top-level replies quote.
  const canAsk = event.parentId && !routed.existingThreadId ? deps.canAsk : undefined
  if (!hasAttachments && !canAsk) {
    return { text, images: [] }
  }
  return prepareLarkInboundMessage({
    client,
    event,
    text,
    agent: routed.bot.agent,
    ensureChat: deps.ensureChat,
    ...(canAsk
      ? { canAsk: (openId: string) => canAsk(routed.app.appId, routed.bot.id, openId) }
      : {})
  })
}
