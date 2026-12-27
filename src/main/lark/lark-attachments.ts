// Lark inbound attachment adapter on the shared connector attachment pipeline.
import type { Bot } from '../../shared/bot-types'
import { formatConnectorFileLines } from '../../shared/connectors/connector-file-line'
import { FetchResponseBodyTooLargeError } from '../../shared/network/fetch-response-body'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  MAX_INBOUND_ATTACHMENTS,
  resolveInboundAttachments,
  type InboundAttachmentErrorKind,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import { canIncludeLocalGroupAttachments } from '../local-connectors/sender-role'
import { formatLarkMessageRef } from './lark-action-refs'
import { replyLarkNote } from './lark-bridge-delivery'
import {
  asLarkRecord,
  asLarkString,
  isLarkPermissionPendingError,
  LarkApiError
} from './lark-http-transport'
import { ATTACHMENT_ONLY_MSG_TYPES } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const LARK_DOWNLOAD_REFUSALS = new Map<number | null, InboundAttachmentErrorKind>([
  [234037, 'too_large'],
  // Worded as missing permissions, but Lark's docs tie it to external groups.
  [234009, 'external_group'],
  [234038, 'restricted']
])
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

/** Admits attachments only from human senders already allowed to ask this bot in the chat. */
export function canIncludeLarkMessageAttachments(
  msg: Pick<LarkListedMessage, 'senderType' | 'senderId'>,
  scope: {
    bot: Partial<Pick<Bot, 'members'>>
    appId: string
    ownerOpenId?: string
    chatId: string
  }
): boolean {
  if (msg.senderType !== 'user' || !msg.senderId) {
    return false
  }
  const bot = { members: scope.bot.members ?? [] }
  return canIncludeLocalGroupAttachments(
    bot,
    'lark',
    scope.appId,
    scope.ownerOpenId,
    scope.chatId,
    msg.senderId
  )
}

/** Formats attachment placeholder lines for a Feishu/Lark message (`downloadRef` non-null adds `--download`). */
export function formatLarkAttachmentLines(
  msgType: string,
  bodyContent: string,
  downloadRef: string | null
): string {
  const attachments = listLarkMessageAttachments(msgType, bodyContent)
  if (attachments.length === 0) {
    return ''
  }
  return formatConnectorFileLines(
    attachments.map((item) =>
      item.kind === 'unsupported'
        ? { kind: item.name === 'sticker' ? 'sticker' : 'attachment' }
        : {
            id: item.key,
            kind: item.kind,
            name: item.name !== item.kind ? item.name : undefined,
            type: item.mimeType
          }
    ),
    downloadRef,
    'lark'
  )
}

/** Formats attachment placeholder lines for a topic-history message (admitted senders get `--download`). */
export function formatLarkTopicAttachmentLines(
  msg: LarkListedMessage,
  routed: LarkRoutedMessage
): string {
  const { app, bot, event } = routed
  const chatId = msg.chatId ?? event.chatId
  const downloadable = canIncludeLarkMessageAttachments(msg, {
    bot,
    appId: app.appId,
    ownerOpenId: app.ownerOpenId,
    chatId
  })
  const ref = downloadable
    ? formatLarkMessageRef(app.appId, chatId, msg.messageId, msg.threadId ?? event.threadId)
    : null
  return formatLarkAttachmentLines(msg.msgType, msg.bodyContent ?? '', ref)
}

export function mapLarkDownloadError(error: unknown): InboundAttachmentError {
  if (error instanceof FetchResponseBodyTooLargeError) {
    return new InboundAttachmentError('too_large', error.message)
  }
  if (error instanceof LarkApiError) {
    const kind =
      LARK_DOWNLOAD_REFUSALS.get(error.code) ??
      (error.httpStatus === 413
        ? 'too_large'
        : error.httpStatus === 403 || isLarkPermissionPendingError(error)
          ? 'permission'
          : 'failed')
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
