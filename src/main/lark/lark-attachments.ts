// Lark inbound attachment adapter on the shared connector attachment pipeline.
import { FetchResponseBodyTooLargeError } from '../../shared/network/fetch-response-body'
import {
  formatInboundPromptWithAttachments,
  InboundAttachmentError,
  releaseInboundAttachmentPaths,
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
import type { LarkRestClient } from './lark-rest-client'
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

const isRetryableResourceMiss = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  (error.httpStatus === 400 || error.httpStatus === 404) &&
  mapLarkDownloadError(error).kind === 'failed'

/** Downloads a merge_forward child attachment, falling back to the outer container id on 400/404. */
export async function downloadLarkChildAttachment(params: {
  client: LarkRestClient
  childMessageId: string
  rootMessageId: string
  item: InboundAttachmentItem
  maxBytes: number
  signal: AbortSignal
}): Promise<Buffer> {
  const type = params.item.kind === 'image' ? 'image' : 'file'
  try {
    const { bytes } = await params.client.downloadMessageResource({
      messageId: params.childMessageId,
      fileKey: params.item.key,
      type,
      maxBytes: params.maxBytes,
      signal: params.signal
    })
    return bytes
  } catch (error) {
    if (params.childMessageId !== params.rootMessageId && isRetryableResourceMiss(error)) {
      try {
        const { bytes } = await params.client.downloadMessageResource({
          messageId: params.rootMessageId,
          fileKey: params.item.key,
          type,
          maxBytes: params.maxBytes,
          signal: params.signal
        })
        return bytes
      } catch (fallbackError) {
        throw mapLarkDownloadError(fallbackError)
      }
    }
    throw mapLarkDownloadError(error)
  }
}

export async function prepareLarkInboundMessage(input: {
  client: LarkRestClient
  event: LarkInboundMessageEvent
  text: string
  agent?: string
  ensureChat?: () => Promise<unknown> | undefined
  signal?: AbortSignal
}): Promise<{ text: string; images: string[]; stagedPaths?: string[] }> {
  if (input.signal?.aborted) {
    return { text: '', images: [] }
  }
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: (ev) => listLarkMessageAttachments(ev.msgType, ev.content),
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
          throw mapLarkDownloadError(error)
        }
      }
    },
    input.event,
    { agent: input.agent, ensureChat: input.ensureChat, signal: input.signal }
  )
  if (input.signal?.aborted) {
    await releaseInboundAttachmentPaths(resolved.storedPaths)
    return { text: '', images: [] }
  }
  if (resolved.notice) {
    await replyLarkNote(input.client, input.event.messageId, resolved.notice)
  }
  if (input.signal?.aborted) {
    await releaseInboundAttachmentPaths(resolved.storedPaths)
    return { text: '', images: [] }
  }
  return {
    text: formatInboundPromptWithAttachments([input.text], resolved.promptLines),
    images: resolved.inlineImagePaths,
    ...(resolved.storedPaths.length > 0 ? { stagedPaths: resolved.storedPaths } : {})
  }
}
