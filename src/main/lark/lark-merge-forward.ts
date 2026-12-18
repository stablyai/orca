// Expands inbound Feishu/Lark merge_forward messages into bounded forwarded context and child attachments.
import { botMemberSource } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import {
  formatInboundPromptWithAttachments,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import { listLarkMessageAttachments, mapLarkDownloadError } from './lark-attachments'
import { replyLarkNote } from './lark-bridge-delivery'
import { LarkApiError } from './lark-http-transport'
import { extractLarkMessageText } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import { clipTopicText, extractCardTitle } from './lark-topic-history'

export const MAX_FORWARD_CHILDREN = 50
export const MAX_FORWARD_MESSAGE_CHARS = 2_000
export const MAX_FORWARD_TOTAL_CHARS = 20_000
const LARK_FILE_NOT_IN_MSG_CODE = 234003
const TRUNCATED_MARKER = '\n... [forwarded content truncated]'
const UNREADABLE_USER_NOTE = "Couldn't read the forwarded messages."
const UNREADABLE_AGENT_NOTE =
  "This message is a merged-forwarded conversation, but Orca couldn't read the forwarded messages."

const parseMs = (v?: string): number => {
  const ms = v ? Number(v) : Number.NaN
  return Number.isFinite(ms) && ms >= 0 ? ms : 0
}
const formatTime = (v?: string): string | undefined => {
  const ms = parseMs(v)
  const d = ms > 0 ? new Date(ms) : null
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined
}

const attachmentStub = (item: InboundAttachmentItem): string =>
  item.kind === 'file' && item.name && item.name !== 'file'
    ? `[file: ${item.name}]`
    : item.kind === 'unsupported'
      ? `[${item.name === 'sticker' ? 'sticker' : 'attachment'}]`
      : `[${item.kind}]`

function formatChildBody(item: LarkListedMessage): string {
  if (item.msgType === 'merge_forward') {
    return '[Nested merged forward]'
  }
  const content = item.bodyContent ?? ''
  if (item.msgType === 'interactive') {
    return clipTopicText(extractCardTitle(content), MAX_FORWARD_MESSAGE_CHARS)
  }
  const text =
    item.msgType === 'text' || item.msgType === 'post'
      ? (extractLarkMessageText(item.msgType, content, item.mentions ?? []) ?? '')
          .replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1')
          .trim()
      : ''
  const stubs = listLarkMessageAttachments(item.msgType, content).map(attachmentStub).join(' ')
  const combined = [text, stubs].filter(Boolean).join(' ')
  return combined ? clipTopicText(combined, MAX_FORWARD_MESSAGE_CHARS) : `[${item.msgType}]`
}

export function renderMergeForwardItems(
  items: readonly LarkListedMessage[],
  containerMessageId: string,
  resolveSenderName?: (item: LarkListedMessage) => string | undefined
): { text: string; selected: LarkListedMessage[] } {
  const children = items
    .filter((item) => !item.deleted && item.messageId !== containerMessageId)
    .sort((a, b) => parseMs(a.createTime) - parseMs(b.createTime))

  if (children.length === 0) {
    return { text: '[No readable forwarded messages]', selected: [] }
  }
  const selected = children.slice(0, MAX_FORWARD_CHILDREN)
  const lines = selected.map((child) => {
    const ts = formatTime(child.createTime)
    const sender = child.senderId ? (resolveSenderName?.(child) ?? child.senderId) : undefined
    return `- ${ts ? `[${ts}] ` : ''}${sender ? `${sender}: ` : ''}${formatChildBody(child)}`
  })
  if (children.length > selected.length) {
    lines.push(`... and ${children.length - selected.length} more messages`)
  }
  return {
    text: clipTopicText(lines.join('\n'), MAX_FORWARD_TOTAL_CHARS, TRUNCATED_MARKER),
    selected
  }
}

const isMissingResourceError = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  (error.httpStatus === 400 || error.httpStatus === 404 || error.code === LARK_FILE_NOT_IN_MSG_CODE)

// Per Multica (context_media.go), Feishu addresses forwarded child resource keys via the outer
// container message_id; try the container id first and fall back to the child id on 400/404/234003.
async function downloadForwardResource(
  client: LarkRestClient,
  childId: string | undefined,
  containerId: string,
  item: InboundAttachmentItem,
  opts: { maxBytes: number; signal: AbortSignal }
): Promise<Buffer> {
  const type = item.kind === 'image' ? 'image' : 'file'
  const fetchBy = (messageId: string) =>
    client.downloadMessageResource({ messageId, fileKey: item.key, type, ...opts })
  try {
    return (await fetchBy(containerId)).bytes
  } catch (error) {
    if (childId && childId !== containerId && isMissingResourceError(error)) {
      try {
        return (await fetchBy(childId)).bytes
      } catch (fallbackError) {
        throw mapLarkDownloadError(fallbackError)
      }
    }
    throw mapLarkDownloadError(error)
  }
}

export async function expandLarkMergeForward(input: {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  resolveLocalBotName?: (appId: string) => string | undefined
  ensureChat?: () => Promise<unknown> | undefined
}): Promise<{
  text: string
  images: string[]
  extraContext?: ConnectorContextItem[]
  extraNote?: string
}> {
  const { client, routed, stateStore } = input
  const { app, bot, event } = routed
  let items: LarkListedMessage[]
  try {
    items = await client.getMessage(event.messageId)
  } catch (error) {
    console.warn('[lark-bridge] merge_forward fetch failed; continuing with raw message', {
      appId: app.appId,
      messageId: event.messageId,
      error
    })
    await replyLarkNote(client, event.messageId, UNREADABLE_USER_NOTE)
    return {
      text: routed.text || 'Merged and Forwarded Message',
      images: [],
      extraNote: UNREADABLE_AGENT_NOTE
    }
  }

  const names = new Map<string, string>()
  const addName = (id?: string, name?: string) => {
    if (id && name && name !== id && !names.has(id)) {
      names.set(id, name)
    }
  }
  addName(app.ownerOpenId, app.ownerName)
  bot.members
    .filter((m) => botMemberSource(m) === 'lark' && m.workspaceId === app.appId)
    .forEach((m) => addName(m.id, m.name))
  stateStore.listSeenPeople(app.appId).forEach((p) => addName(p.openId, p.name))
  ;[...event.mentions, ...items.flatMap((m) => m.mentions ?? [])].forEach((m) =>
    addName(m.openId, m.name)
  )

  const { text: rendered, selected } = renderMergeForwardItems(items, event.messageId, (child) =>
    !child.senderId
      ? undefined
      : child.senderType !== 'user'
        ? (input.resolveLocalBotName?.(child.senderId) ?? names.get(child.senderId))
        : names.get(child.senderId)
  )

  const childIdByItem = new WeakMap<InboundAttachmentItem, string>()
  const childAttachments = selected.flatMap((child) =>
    listLarkMessageAttachments(child.msgType, child.bodyContent ?? '').map((attachment) => {
      childIdByItem.set(attachment, child.messageId)
      return attachment
    })
  )

  let promptLines: string[] = []
  let images: string[] = []
  if (childAttachments.length > 0) {
    const resolved = await resolveInboundAttachments(
      {
        listAttachments: () => childAttachments,
        downloadAttachment: (item, opts) =>
          downloadForwardResource(client, childIdByItem.get(item), event.messageId, item, opts)
      },
      event,
      { agent: bot.agent, ensureChat: input.ensureChat }
    )
    if (resolved.notice) {
      await replyLarkNote(client, event.messageId, resolved.notice)
    }
    ;({ promptLines, inlineImagePaths: images } = resolved)
  }

  return {
    text: formatInboundPromptWithAttachments(['Forwarded messages.'], promptLines),
    images,
    extraContext: [{ kind: 'forwarded', text: rendered }]
  }
}
