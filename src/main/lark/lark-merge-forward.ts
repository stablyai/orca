// Expands inbound Feishu/Lark merge_forward messages into bounded forwarded context and child attachments.
import { botMemberSource } from '#shared/bot-types'
import type { ConnectorContextItem } from '#shared/connectors/connector-cloud-contract'
import {
  formatInboundPromptWithAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import {
  listLarkMessageAttachments,
  mapLarkDownloadError,
  prepareLarkInboundMessage,
  type LarkAttachmentSource
} from './lark-attachments'
import { replyLarkNote } from './lark-bridge-delivery'
import { LarkApiError } from './lark-http-transport'
import { formatLarkListedMessage } from './lark-message-text'
import { addLarkCardNames, withOriginalLarkCards } from './lark-original-cards'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import { clipTopicText } from './lark-topic-history'

const MAX_FORWARD_CHILDREN = 50
const MAX_FORWARD_MESSAGE_CHARS = 2_000
const MAX_FORWARD_TOTAL_CHARS = 20_000
const LARK_FILE_NOT_IN_MSG_CODE = 234003
const TRUNCATED_MARKER = '\n... [forwarded content truncated]'
const QUOTE_TRUNCATED_MARKER = '\n... [quoted message truncated]'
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

function formatChildBody(
  item: LarkListedMessage,
  mentionNames?: ReadonlyMap<string, string>,
  maxChars = MAX_FORWARD_MESSAGE_CHARS,
  truncatedMarker?: string
): string {
  if (item.msgType === 'merge_forward') {
    return '[Nested merged forward]'
  }
  const content = item.bodyContent ?? ''
  const text = ['text', 'post', 'interactive'].includes(item.msgType)
    ? formatLarkListedMessage(item, { mentionNames })
    : ''
  const stubs = listLarkMessageAttachments(item.msgType, content).map(attachmentStub).join(' ')
  const combined = [text, stubs].filter(Boolean).join(' ')
  return combined ? clipTopicText(combined, maxChars, truncatedMarker) : `[${item.msgType}]`
}

function renderMergeForwardItems(
  items: readonly LarkListedMessage[],
  containerMessageId: string,
  resolveSenderName?: (item: LarkListedMessage) => string | undefined,
  mentionNames?: ReadonlyMap<string, string>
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
    return `- ${ts ? `[${ts}] ` : ''}${sender ? `${sender}: ` : ''}${formatChildBody(child, mentionNames)}`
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
  // Any other kind is a refusal Lark gave a reason for, so the child id must not be tried.
  mapLarkDownloadError(error).kind === 'failed' &&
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

export type LarkInboundExpandInput = {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  resolveLocalBotName?: (appId: string) => string | undefined
  ensureChat?: () => Promise<unknown> | undefined
}

export type LarkPreparedInbound = {
  text: string
  images: string[]
  extraContext?: ConnectorContextItem[]
  extraNote?: string
}

export async function readLarkFetchedMessage(
  input: LarkInboundExpandInput,
  fetched: LarkListedMessage[],
  target: LarkListedMessage
): Promise<{ senderName?: string; text: string; attachments: LarkAttachmentSource[] }> {
  const { app, bot, event } = input.routed
  const items = await withOriginalLarkCards(fetched, (request) =>
    input.client.getMessage(target.messageId, request)
  )
  const names = new Map<string, string>()
  const addName = (id?: string, name?: string) => {
    if (id && name && name !== id && !names.has(id)) {
      names.set(id, name)
    }
  }
  addName(app.ownerOpenId, app.ownerName)
  addName(app.botOpenId, app.botName)
  addName(app.appId, app.botName)
  bot.members
    .filter((m) => botMemberSource(m) === 'lark' && m.workspaceId === app.appId)
    .forEach((m) => addName(m.id, m.name))
  input.stateStore.listSeenPeople(app.appId).forEach((p) => addName(p.openId, p.name))
  ;[...event.mentions, ...items.flatMap((m) => m.mentions ?? [])].forEach((m) =>
    addName(m.openId, m.name)
  )
  await addLarkCardNames(names, items, input.client, event.chatId)
  const resolveName = (msg: LarkListedMessage) =>
    !msg.senderId
      ? undefined
      : msg.senderType !== 'user'
        ? (input.resolveLocalBotName?.(msg.senderId) ?? names.get(msg.senderId))
        : names.get(msg.senderId)
  const senderName = resolveName(target) ?? target.senderId
  const forward =
    target.msgType === 'merge_forward'
      ? renderMergeForwardItems(items, target.messageId, resolveName, names)
      : null
  const attachments: LarkAttachmentSource[] = (forward ? forward.selected : [target]).flatMap(
    (msg) =>
      listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '').map((item) => ({
        item,
        download: (it, opts) =>
          downloadForwardResource(input.client, msg.messageId, target.messageId, it, opts)
      }))
  )
  return {
    senderName,
    text: forward
      ? forward.text
      : formatChildBody(
          items.find((m) => m.messageId === target.messageId) ?? target,
          names,
          // A quote is one message, so it gets the room a whole forward has.
          MAX_FORWARD_TOTAL_CHARS,
          QUOTE_TRUNCATED_MARKER
        ),
    attachments
  }
}

export async function expandLarkMergeForward(
  input: LarkInboundExpandInput
): Promise<LarkPreparedInbound> {
  const { client, routed } = input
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

  const { text: rendered, attachments } = await readLarkFetchedMessage(input, items, {
    messageId: event.messageId,
    msgType: 'merge_forward'
  })
  const { images, extraPromptLines } = await prepareLarkInboundMessage({
    client,
    event,
    text: '',
    agent: bot.agent,
    ensureChat: input.ensureChat,
    extraAttachments: attachments
  })
  return {
    text: formatInboundPromptWithAttachments(['Forwarded messages.'], extraPromptLines),
    images,
    extraContext: [{ kind: 'forwarded', text: rendered }]
  }
}
