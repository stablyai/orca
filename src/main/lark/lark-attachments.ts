// Lark inbound attachment adapter on the shared connector attachment pipeline.
import { FetchResponseBodyTooLargeError } from '../../shared/network/fetch-response-body'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  resolveInboundAttachments,
  type InboundAttachmentItem,
  type SaveInboundAttachment
} from '../external-conversations/connector-inbound-attachments'
import { replyLarkNote } from './lark-bridge-delivery'
import {
  asLarkRecord,
  asLarkString,
  isLarkPermissionPendingError,
  LarkApiError
} from './lark-http-transport'
import { ATTACHMENT_ONLY_MSG_TYPES } from './lark-message-text'
import type { LarkRestClient } from './lark-rest-client'
import type { LarkInboundMessageEvent } from './lark-ws-events'

const LARK_FILE_TOO_LARGE_CODE = 234037
const LARK_UNAVAILABLE_CODES = new Set([234008, 230011])
const MAX_PARSED_LARK_ATTACHMENTS = 64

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
      const defaults =
        kind === 'audio'
          ? { name: 'audio.opus', mimeType: 'audio/ogg', kind: 'audio' as const }
          : kind === 'media'
            ? { name: 'video.mp4', mimeType: 'video/mp4', kind: 'video' as const }
            : { name: 'file', kind: 'file' as const }
      items.push({
        ...defaults,
        key: asLarkString(data?.file_key) ?? '',
        name: asLarkString(data?.file_name) ?? defaults.name
      })
    } else if (kind === 'sticker') {
      items.push({ key: '', name: 'sticker', kind: 'unsupported' })
    }
    if (items.length >= MAX_PARSED_LARK_ATTACHMENTS) {
      break
    }
  }
  return items
}

export const hasLarkMessageAttachments = (msgType: string, content: string): boolean =>
  listLarkMessageAttachments(msgType, content).length > 0

function mapLarkDownloadError(error: unknown, signal: AbortSignal): InboundAttachmentError {
  if (error instanceof InboundAttachmentError) {
    return error
  }
  if (error instanceof FetchResponseBodyTooLargeError) {
    return new InboundAttachmentError('too_large', error.message)
  }
  if (error instanceof LarkApiError) {
    const kind =
      error.code === LARK_FILE_TOO_LARGE_CODE || error.httpStatus === 413
        ? 'too_large'
        : error.httpStatus === 403 || isLarkPermissionPendingError(error)
          ? 'permission'
          : error.httpStatus === 404 ||
              (error.code !== null && LARK_UNAVAILABLE_CODES.has(error.code))
            ? 'unavailable'
            : 'failed'
    return new InboundAttachmentError(kind, error.message)
  }
  return new InboundAttachmentError(signal.aborted ? 'timeout' : 'failed')
}

export async function prepareLarkInboundMessage(input: {
  client: LarkRestClient
  event: LarkInboundMessageEvent
  text: string
  agent?: string
  saveFile?: SaveInboundAttachment
  ensureChat?: () => Promise<unknown> | undefined
}): Promise<{ text: string; images: string[] }> {
  const resolved = await resolveInboundAttachments(
    {
      source: 'lark',
      listAttachments: (event) => listLarkMessageAttachments(event.msgType, event.content),
      downloadAttachment: async (item, { maxBytes, signal }) => {
        try {
          const { bytes } = await input.client.downloadMessageResource({
            messageId: input.event.messageId,
            fileKey: item.key,
            type: item.kind === 'image' ? 'image' : 'file',
            maxBytes,
            signal
          })
          return bytes
        } catch (error) {
          throw mapLarkDownloadError(error, signal)
        }
      }
    },
    input.event,
    { agent: input.agent, saveFile: input.saveFile, ensureChat: input.ensureChat }
  )
  if (resolved.notice) {
    await replyLarkNote(input.client, input.event.messageId, resolved.notice)
  }
  return {
    text: formatInboundPromptWithAttachments([input.text], resolved.promptLines),
    images: resolved.inlineImagePaths
  }
}
