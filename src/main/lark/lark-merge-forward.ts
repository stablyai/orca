// Expands Feishu/Lark merge_forward messages and resolves their child attachments.
import type { Bot } from '../../shared/bot-types'
import {
  formatInboundPromptWithAttachments,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import {
  hasLarkMessageAttachments,
  mapLarkDownloadError,
  prepareLarkInboundMessage
} from './lark-attachments'
import { replyLarkNote } from './lark-bridge-delivery'
import type { LarkAppCredential } from './lark-credential-store'
import { isLarkPermissionPendingError, LarkApiError } from './lark-http-transport'
import {
  buildMergeForwardNameMap,
  formatMergeForwardBody,
  MERGE_FORWARD_MSG_TYPE,
  selectMergeForwardChildren
} from './lark-merge-forward-format'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export { MERGE_FORWARD_MSG_TYPE, selectMergeForwardChildren } from './lark-merge-forward-format'

export const MERGE_FORWARD_FETCH_TIMEOUT_MS = 10_000

const PERMISSION_NOTE =
  'Could not read the merged-forwarded messages — check bot message read permissions and retry.'
const FAILED_NOTE = 'Could not expand the merged-forwarded messages; please resend them separately.'

function isLarkReadPermissionError(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    (error.httpStatus === 403 || isLarkPermissionPendingError(error))
  )
}

function isRetryableResourceMiss(error: unknown): boolean {
  return (
    error instanceof LarkApiError &&
    (error.httpStatus === 400 || error.httpStatus === 404) &&
    mapLarkDownloadError(error).kind === 'failed'
  )
}

async function downloadChildAttachment(params: {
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

export async function prepareLarkMergeForwardMessage(input: {
  client: LarkRestClient
  event: LarkInboundMessageEvent
  app: LarkAppCredential
  bot: Bot
  stateStore: LarkStateStore
  resolveLocalBotName?: (appId: string) => string | undefined
  ensureChat?: () => Promise<unknown> | undefined
  timeoutMs?: number
}): Promise<{ text: string; images: string[] }> {
  let items: LarkListedMessage[]
  try {
    items = await input.client.getMessage(input.event.messageId, {
      maxRateLimitRetries: 0,
      timeoutMs: input.timeoutMs ?? MERGE_FORWARD_FETCH_TIMEOUT_MS
    })
  } catch (error) {
    const permission = isLarkReadPermissionError(error)
    console.warn('[lark-bridge] merge_forward expansion failed', {
      appId: input.app.appId,
      messageId: input.event.messageId,
      permission,
      error
    })
    await replyLarkNote(
      input.client,
      input.event.messageId,
      permission ? PERMISSION_NOTE : FAILED_NOTE
    )
    const reason = permission ? 'missing message read permissions' : 'could not fetch messages'
    return {
      text: `[Merged and forwarded messages (message_id: ${input.event.messageId}) could not be expanded: ${reason}]`,
      images: []
    }
  }

  const children = selectMergeForwardChildren(items, input.event.messageId)
  const names = buildMergeForwardNameMap({
    app: input.app,
    bot: input.bot,
    stateStore: input.stateStore,
    children
  })
  const formatted = formatMergeForwardBody({
    children,
    names,
    botOpenId: input.app.botOpenId,
    resolveLocalBotName: input.resolveLocalBotName
  })

  if (formatted.attachments.length === 0) {
    return {
      text:
        formatted.text ??
        `[Merged and forwarded messages (message_id: ${input.event.messageId}): no readable messages]`,
      images: []
    }
  }

  const sourceMessageIdByItem = new Map<InboundAttachmentItem, string>(
    formatted.attachments.map(({ item, messageId }) => [item, messageId])
  )
  const resolved = await resolveInboundAttachments(
    {
      listAttachments: (list) => list.map(({ item }) => item),
      downloadAttachment: (item, { maxBytes, signal }) =>
        downloadChildAttachment({
          client: input.client,
          childMessageId: sourceMessageIdByItem.get(item) ?? input.event.messageId,
          rootMessageId: input.event.messageId,
          item,
          maxBytes,
          signal
        })
    },
    formatted.attachments,
    { agent: input.bot.agent, ensureChat: input.ensureChat }
  )
  if (resolved.notice) {
    await replyLarkNote(input.client, input.event.messageId, resolved.notice)
  }
  const promptText = formatInboundPromptWithAttachments(
    [formatted.text ?? undefined],
    resolved.promptLines
  )
  return {
    text:
      promptText ||
      `[Merged and forwarded messages (message_id: ${input.event.messageId}): no readable messages]`,
    images: resolved.inlineImagePaths
  }
}

/** Resolves inbound text and attachments for standard messages and merge_forward containers. */
export async function prepareLarkInboundContent(input: {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  resolveLocalBotName?: (appId: string) => string | undefined
  ensureChat?: () => Promise<unknown> | undefined
}): Promise<{ text: string; images: string[] } | null> {
  const { routed } = input
  if (routed.event.msgType === MERGE_FORWARD_MSG_TYPE) {
    return prepareLarkMergeForwardMessage({
      client: input.client,
      event: routed.event,
      app: routed.app,
      bot: routed.bot,
      stateStore: input.stateStore,
      resolveLocalBotName: input.resolveLocalBotName,
      ensureChat: input.ensureChat
    })
  }
  if (!hasLarkMessageAttachments(routed.event.msgType, routed.event.content)) {
    return { text: routed.text, images: [] }
  }
  const prepared = await prepareLarkInboundMessage({
    client: input.client,
    event: routed.event,
    text: routed.text,
    agent: routed.bot.agent,
    ensureChat: input.ensureChat
  })
  return prepared.text ? prepared : null
}

/** Text-only expansion for merge_forward entries encountered inside group topic history. */
export async function expandLarkMergeForwardForHistory(input: {
  client: LarkRestClient
  messageId: string
  app: LarkAppCredential
  bot: Bot
  stateStore: LarkStateStore
  names: ReadonlyMap<string, string>
  resolveLocalBotName?: (appId: string) => string | undefined
  maxTotalChars?: number
}): Promise<string | null> {
  try {
    const items = await input.client.getMessage(input.messageId, { maxRateLimitRetries: 0 })
    const children = selectMergeForwardChildren(items, input.messageId)
    if (children.length === 0) {
      return null
    }
    const names = buildMergeForwardNameMap({
      app: input.app,
      bot: input.bot,
      stateStore: input.stateStore,
      children,
      extraNames: input.names
    })
    return formatMergeForwardBody({
      children,
      names,
      botOpenId: input.app.botOpenId,
      resolveLocalBotName: input.resolveLocalBotName,
      maxTotalChars: input.maxTotalChars
    }).text
  } catch {
    return null
  }
}
