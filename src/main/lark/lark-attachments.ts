// Lark inbound attachment adapter on the shared connector attachment pipeline.
import { stat } from 'node:fs/promises'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import { FetchResponseBodyTooLargeError } from '../../shared/network/fetch-response-body'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  MAX_INBOUND_ATTACHMENTS,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import { localGroupAllowed, localSenderRole } from '../local-connectors/admission'
import { replyLarkNote } from './lark-bridge-delivery'
import {
  asLarkRecord,
  asLarkString,
  isLarkPermissionPendingError,
  LarkApiError
} from './lark-http-transport'
import { ATTACHMENT_ONLY_MSG_TYPES, formatLarkListedMessage } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const SKIPPED_TOPIC_ATTACHMENTS_NOTE =
  'Skipped attachments from earlier topic messages (only attachments from allowed senders are included).'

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

export const larkAttachmentStub = (item: InboundAttachmentItem): string =>
  item.kind === 'file' && item.name && item.name !== 'file'
    ? `[file: ${item.name}]`
    : item.kind === 'unsupported'
      ? `[${item.name === 'sticker' ? 'sticker' : 'attachment'}]`
      : `[${item.kind}]`

export function canIncludeLarkMessageAttachments(
  msg: Pick<LarkListedMessage, 'senderType' | 'senderId'>,
  routed: LarkRoutedMessage
): boolean {
  const { app, bot, event, isGroup } = routed
  if (msg.senderType !== 'user' || !msg.senderId) {
    return false
  }
  return isGroup
    ? localSenderRole(bot, 'lark', app.appId, app.ownerOpenId, msg.senderId) !== null ||
        localGroupAllowed(bot, 'lark', app.appId, event.chatId)
    : msg.senderId === event.senderOpenId
}

export function formatLarkTopicHistoryText(
  msg: LarkListedMessage,
  localCardText?: string
): string | null {
  const text = formatLarkListedMessage(msg, { localCardText })
  if (msg.msgType === 'interactive' || msg.msgType === 'merge_forward') {
    return text
  }
  const stubs = listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '')
    .map(larkAttachmentStub)
    .join(' ')
  return [text, stubs].filter(Boolean).join(' ') || null
}

export type LarkTopicHistoryAttachment = {
  itemIndex: number
  messageId: string
  item: InboundAttachmentItem
}

export function collectLarkTopicAttachments(
  entries: readonly { itemIndex: number; msg: LarkListedMessage }[],
  routed: LarkRoutedMessage
): { attachments: LarkTopicHistoryAttachment[]; skippedSenderAttachments: boolean } {
  const attachments: LarkTopicHistoryAttachment[] = []
  let skippedSenderAttachments = false
  for (const { itemIndex, msg } of entries) {
    const downloadable = listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '').filter(
      (a) => a.kind !== 'unsupported'
    )
    if (downloadable.length === 0) {
      continue
    }
    if (canIncludeLarkMessageAttachments(msg, routed)) {
      for (const item of downloadable) {
        attachments.push({ itemIndex, messageId: msg.messageId, item })
      }
    } else if (msg.senderType === 'user') {
      skippedSenderAttachments = true
    }
  }
  return { attachments, skippedSenderAttachments }
}

export async function resolveLarkTopicAttachments(input: {
  client: LarkRestClient
  routed: LarkRoutedMessage
  items: readonly ConnectorContextItem[]
  attachments: readonly LarkTopicHistoryAttachment[]
  skippedSenderAttachments: boolean
  existingImages: readonly string[]
  ensureChat?: () => Promise<unknown> | undefined
}): Promise<{ items: ConnectorContextItem[]; images: string[]; note?: string }> {
  const { client, routed, attachments, skippedSenderAttachments, existingImages } = input
  const ownCount = listLarkMessageAttachments(routed.event.msgType, routed.event.content).length
  const cap = Math.max(0, MAX_INBOUND_ATTACHMENTS - ownCount)
  const sizes = await Promise.all(
    existingImages.map((imgPath) =>
      stat(imgPath).then(
        (s) => s.size,
        () => 0
      )
    )
  )
  const usedInlineBytes = sizes.reduce((sum, n) => sum + n, 0)
  const byItem = new WeakMap(attachments.map((entry) => [entry.item, entry]))
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: () => attachments.map((entry) => entry.item),
      downloadAttachment: async (item, opts) => {
        const entry = byItem.get(item)
        try {
          const { bytes } = await client.downloadMessageResource({
            messageId: entry?.messageId ?? routed.event.messageId,
            fileKey: item.key,
            type: item.kind === 'image' ? 'image' : 'file',
            ...opts
          })
          return bytes
        } catch (error) {
          throw mapLarkDownloadError(error)
        }
      }
    },
    routed.event,
    {
      agent: routed.bot.agent,
      ensureChat: input.ensureChat,
      maxAttachments: cap,
      usedInlineBytes,
      suppressCapNotice: ownCount > MAX_INBOUND_ATTACHMENTS
    }
  )
  const skippedNote = skippedSenderAttachments ? SKIPPED_TOPIC_ATTACHMENTS_NOTE : undefined
  const combinedNotice = [skippedNote, resolved.notice].filter(Boolean).join('\n')
  if (combinedNotice) {
    await replyLarkNote(client, routed.event.messageId, combinedNotice)
  }
  const linesByIndex = new Map<number, string[]>()
  attachments.slice(0, cap).forEach((entry, idx) => {
    const line = resolved.promptLines[idx]
    if (line) {
      const list = linesByIndex.get(entry.itemIndex) ?? []
      list.push(line)
      linesByIndex.set(entry.itemIndex, list)
    }
  })
  const nextItems = input.items.map((item, idx) => {
    const lines = linesByIndex.get(idx)
    return lines && (item.kind === 'earlier' || item.kind === 'no_access')
      ? { ...item, text: formatInboundPromptWithAttachments([item.text], lines) }
      : item
  })
  return {
    items: nextItems,
    images: [...existingImages, ...resolved.inlineImagePaths],
    note: skippedNote
  }
}

export function mapLarkDownloadError(error: unknown): InboundAttachmentError {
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

export type LarkAttachmentSource = {
  item: InboundAttachmentItem
  download: (
    item: InboundAttachmentItem,
    opts: { maxBytes: number; signal: AbortSignal }
  ) => Promise<Buffer>
}

export async function prepareLarkInboundMessage(input: {
  client: LarkRestClient
  event: LarkInboundMessageEvent
  text: string
  agent?: string
  ensureChat?: () => Promise<unknown> | undefined
  extraAttachments?: readonly LarkAttachmentSource[]
  extraNotice?: string
}): Promise<{ text: string; images: string[]; extraPromptLines: string[] }> {
  const own = listLarkMessageAttachments(input.event.msgType, input.event.content)
  const extra = input.extraAttachments ?? []
  const downloaders = new WeakMap(extra.map((e) => [e.item, e.download]))
  const all = [...own, ...extra.map((e) => e.item)]
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: () => all,
      downloadAttachment: async (item, opts) => {
        const custom = downloaders.get(item)
        if (custom) {
          return custom(item, opts)
        }
        try {
          const { bytes } = await input.client.downloadMessageResource({
            messageId: input.event.messageId,
            fileKey: item.key,
            type: item.kind === 'image' ? 'image' : 'file',
            ...opts
          })
          return bytes
        } catch (error) {
          throw mapLarkDownloadError(error)
        }
      }
    },
    input.event,
    { agent: input.agent, ensureChat: input.ensureChat }
  )
  const notice = [input.extraNotice, resolved.notice].filter(Boolean).join('\n')
  if (notice) {
    await replyLarkNote(input.client, input.event.messageId, notice)
  }
  const ownCount = own
    .slice(0, MAX_INBOUND_ATTACHMENTS)
    .filter((item) => item.kind !== 'unsupported').length
  return {
    text: formatInboundPromptWithAttachments([input.text], resolved.promptLines.slice(0, ownCount)),
    images: resolved.inlineImagePaths,
    extraPromptLines: resolved.promptLines.slice(ownCount)
  }
}
