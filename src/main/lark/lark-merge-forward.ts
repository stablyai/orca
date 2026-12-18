// Expands inbound Feishu/Lark merge_forward messages into bounded forwarded context and child attachments.
import { botMemberSource } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import {
  formatInboundPromptWithAttachments,
  resolveInboundAttachments,
  type InboundAttachmentItem
} from '../external-conversations/connector-inbound-attachments'
import {
  hasLarkMessageAttachments,
  listLarkMessageAttachments,
  mapLarkDownloadError,
  prepareLarkInboundMessage
} from './lark-attachments'
import { replyLarkNote } from './lark-bridge-delivery'
import { asLarkRecord, asLarkString, LarkApiError } from './lark-http-transport'
import { extractLarkMessageText } from './lark-message-text'
import type { LarkListedMessage, LarkRestClient } from './lark-rest-client'
import type { LarkRoutedMessage } from './lark-router-types'
import type { LarkStateStore } from './lark-state-store'
import type { LarkMessageMention } from './lark-ws-events'

export const MAX_FORWARD_CHILDREN = 50
export const MAX_FORWARD_MESSAGE_CHARS = 2_000
export const MAX_FORWARD_TOTAL_CHARS = 20_000
const LARK_FILE_NOT_IN_MSG_CODE = 234003
const TRUNCATED_MARKER = '\n... [forwarded content truncated]'
const UNREADABLE_USER_NOTE = "Couldn't read the forwarded messages."
const UNREADABLE_AGENT_NOTE =
  "This message is a merged-forwarded conversation, but Orca couldn't read the forwarded messages."

export type LarkDispatchContentInput = {
  client: LarkRestClient
  routed: LarkRoutedMessage
  stateStore: LarkStateStore
  resolveLocalBotName?: (appId: string) => string | undefined
  ensureChat?: () => Promise<unknown> | undefined
}
export type LarkDispatchContent = {
  text: string
  images: string[]
  context?: ConnectorContextItem[]
  note?: string
}

const parseMs = (v?: string): number => {
  const ms = v ? Number(v) : Number.NaN
  return Number.isFinite(ms) && ms >= 0 ? ms : 0
}
const formatTime = (v?: string): string | undefined => {
  const ms = parseMs(v)
  const d = ms > 0 ? new Date(ms) : null
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : undefined
}
const sliceSafe = (text: string, max: number): string => {
  if (text.length <= max) {
    return text
  }
  const c = text.charCodeAt(max - 1)
  return text.slice(0, c >= 0xd800 && c <= 0xdbff ? max - 1 : max)
}
const clipChild = (text: string): string => {
  const s = text.trim()
  return s.length <= MAX_FORWARD_MESSAGE_CHARS
    ? s
    : `${sliceSafe(s, MAX_FORWARD_MESSAGE_CHARS).trimEnd()}…`
}

function applyMentionNames(text: string, mentions: readonly LarkMessageMention[]): string {
  let out = text
  for (const m of mentions) {
    if (m.name) {
      const esc = m.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      out = out.replace(new RegExp(`${esc}(?![A-Za-z0-9_])`, 'g'), `@${m.name}`)
    }
  }
  return out.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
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
    try {
      return clipChild(asLarkString(asLarkRecord(JSON.parse(content))?.title)?.trim() || '[card]')
    } catch {
      return '[card]'
    }
  }
  if (item.msgType === 'text' || item.msgType === 'post') {
    const mentions = item.mentions ?? []
    const extracted = extractLarkMessageText(item.msgType, content, mentions)
    const substituted = extracted ? applyMentionNames(extracted, mentions) : ''
    if (substituted) {
      return clipChild(substituted)
    }
  }
  const attachments = listLarkMessageAttachments(item.msgType, content)
  return attachments.length > 0 ? attachments.map(attachmentStub).join(' ') : `[${item.msgType}]`
}

export function renderMergeForwardItems(
  items: readonly LarkListedMessage[],
  containerMessageId: string,
  resolveSenderName?: (item: LarkListedMessage) => string | undefined,
  limits: { maxChildren?: number; maxTotalChars?: number } = {}
): { text: string; selected: LarkListedMessage[] } {
  const maxChildren = limits.maxChildren ?? MAX_FORWARD_CHILDREN
  const maxTotalChars = limits.maxTotalChars ?? MAX_FORWARD_TOTAL_CHARS
  const hasContainer = items.some((item) => item.messageId === containerMessageId)
  const children = items
    .filter(
      (item) =>
        !item.deleted &&
        (hasContainer
          ? item.messageId !== containerMessageId
          : !(item.msgType === 'merge_forward' && !item.upperMessageId))
    )
    .sort((a, b) => parseMs(a.createTime) - parseMs(b.createTime))

  if (children.length === 0) {
    return { text: '[No readable forwarded messages]', selected: [] }
  }
  const selected = children.slice(0, maxChildren)
  const lines = selected.map((child) => {
    const ts = formatTime(child.createTime)
    const sender = child.senderId ? (resolveSenderName?.(child) ?? child.senderId) : undefined
    return `- ${ts ? `[${ts}] ` : ''}${sender ? `${sender}: ` : ''}${formatChildBody(child)}`
  })
  if (children.length > selected.length) {
    lines.push(`... and ${children.length - selected.length} more messages`)
  }
  const rendered = lines.join('\n')
  const text =
    rendered.length <= maxTotalChars
      ? rendered
      : `${sliceSafe(rendered, Math.max(0, maxTotalChars - TRUNCATED_MARKER.length)).trimEnd()}${TRUNCATED_MARKER}`
  return { text, selected }
}

const isMissingResourceError = (error: unknown): boolean =>
  error instanceof LarkApiError &&
  (error.httpStatus === 400 || error.httpStatus === 404 || error.code === LARK_FILE_NOT_IN_MSG_CODE)

// Feishu docs state sub-message resource downloads are unsupported without naming child vs
// container message_id; try the child id first, falling back to container id on 400/404/234003.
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
  const primaryId = childId || containerId
  try {
    return (await fetchBy(primaryId)).bytes
  } catch (error) {
    if (primaryId !== containerId && isMissingResourceError(error)) {
      try {
        return (await fetchBy(containerId)).bytes
      } catch (fallbackError) {
        throw mapLarkDownloadError(fallbackError)
      }
    }
    throw mapLarkDownloadError(error)
  }
}

export async function expandLarkMergeForward(
  input: LarkDispatchContentInput
): Promise<LarkDispatchContent> {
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
      note: UNREADABLE_AGENT_NOTE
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
    context: [{ kind: 'forwarded', text: rendered }]
  }
}

export async function prepareLarkDispatchContent(
  input: LarkDispatchContentInput
): Promise<LarkDispatchContent | null> {
  const { routed } = input
  if (routed.event.msgType === 'merge_forward') {
    return expandLarkMergeForward(input)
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
