// Pure selection and bounded formatting helpers for Feishu/Lark merge_forward messages.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { InboundAttachmentItem } from '../external-conversations/connector-inbound-attachments'
import { listLarkMessageAttachments } from './lark-attachments'
import type { LarkAppCredential } from './lark-credential-store'
import { asLarkRecord, asLarkString } from './lark-http-transport'
import { extractLarkMessageText } from './lark-message-text'
import type { LarkListedMessage } from './lark-rest-client'
import type { LarkStateStore } from './lark-state-store'

export const MERGE_FORWARD_MSG_TYPE = 'merge_forward'
export const MAX_MERGE_FORWARD_MESSAGES = 50
export const MAX_MERGE_FORWARD_MESSAGE_CHARS = 2_000
export const MAX_MERGE_FORWARD_TOTAL_CHARS = 20_000

export type MergeForwardChildAttachment = {
  item: InboundAttachmentItem
  messageId: string
}

const parseCreateTime = (value?: string): number | undefined => {
  if (!value) {
    return undefined
  }
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

const clipText = (text: string, maxChars: number): string => {
  const trimmed = text.trim()
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars).trimEnd()}…`
}

/** Filters out container shells and deleted entries, keeping leaf messages in chronological order. */
export function selectMergeForwardChildren(
  items: readonly LarkListedMessage[],
  rootMessageId: string
): LarkListedMessage[] {
  const children = items
    .map((msg, index) => ({ msg, index }))
    .filter(
      ({ msg }) =>
        msg.messageId !== rootMessageId &&
        msg.msgType !== MERGE_FORWARD_MSG_TYPE &&
        msg.deleted !== true
    )
  children.sort((a, b) => {
    const aMs = parseCreateTime(a.msg.createTime)
    const bMs = parseCreateTime(b.msg.createTime)
    if (aMs !== undefined && bMs !== undefined && aMs !== bMs) {
      return aMs - bMs
    }
    return a.index - b.index
  })
  return children.map(({ msg }) => msg)
}

function extractInteractiveCardText(content: string | undefined): string | null {
  if (!content) {
    return null
  }
  try {
    const title = asLarkString(asLarkRecord(JSON.parse(content))?.title)?.trim()
    if (title) {
      return title
    }
  } catch {
    // Fall through to raw text extraction.
  }
  return extractLarkMessageText('interactive', content, [])
}

function extractChildMessageText(msg: LarkListedMessage, botOpenId?: string): string | null {
  const content = msg.bodyContent ?? ''
  if (msg.msgType === 'interactive') {
    return extractInteractiveCardText(content)
  }
  const mentions = msg.mentions ?? []
  let text = extractLarkMessageText(msg.msgType, content, mentions, botOpenId)
  if (!text) {
    return null
  }
  for (const mention of mentions) {
    if (mention.name) {
      const escaped = mention.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      text = text.replace(new RegExp(`${escaped}(?![A-Za-z0-9_])`, 'g'), `@${mention.name}`)
    }
  }
  text = text.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
  return text || null
}

export function buildMergeForwardNameMap(params: {
  app: LarkAppCredential
  bot: Bot
  stateStore: LarkStateStore
  children: readonly LarkListedMessage[]
  extraNames?: ReadonlyMap<string, string>
}): Map<string, string> {
  const names = new Map<string, string>()
  const addName = (id?: string, name?: string) => {
    if (id && name && name !== id && !names.has(id)) {
      names.set(id, name)
    }
  }
  params.extraNames?.forEach((name, id) => addName(id, name))
  addName(params.app.ownerOpenId, params.app.ownerName)
  for (const member of params.bot.members) {
    if (botMemberSource(member) === 'lark' && member.workspaceId === params.app.appId) {
      addName(member.id, member.name)
    }
  }
  for (const seen of params.stateStore.listSeenPeople(params.app.appId)) {
    addName(seen.openId, seen.name)
  }
  for (const child of params.children) {
    for (const mention of child.mentions ?? []) {
      addName(mention.openId, mention.name)
    }
  }
  return names
}

function resolveChildSenderLabel(
  msg: LarkListedMessage,
  names: ReadonlyMap<string, string>,
  resolveLocalBotName?: (appId: string) => string | undefined
): string {
  const id = msg.senderId
  if (!id) {
    return msg.senderType === 'user' ? 'User' : 'Bot'
  }
  if (msg.senderType !== 'user') {
    return resolveLocalBotName?.(id) ?? names.get(id) ?? 'Bot'
  }
  return names.get(id) ?? id
}

function formatChildAttachmentStub(attachments: readonly InboundAttachmentItem[]): string {
  return attachments
    .map((item) => (item.kind === 'image' ? '[image]' : `[${item.kind}: ${item.name}]`))
    .join(' ')
}

export function formatMergeForwardBody(params: {
  children: readonly LarkListedMessage[]
  names: ReadonlyMap<string, string>
  botOpenId?: string
  resolveLocalBotName?: (appId: string) => string | undefined
  maxMessages?: number
  maxMessageChars?: number
  maxTotalChars?: number
}): { text: string | null; attachments: MergeForwardChildAttachment[] } {
  const maxMessages = params.maxMessages ?? MAX_MERGE_FORWARD_MESSAGES
  const maxMessageChars = params.maxMessageChars ?? MAX_MERGE_FORWARD_MESSAGE_CHARS
  const maxTotalChars = params.maxTotalChars ?? MAX_MERGE_FORWARD_TOTAL_CHARS

  const limited = params.children.slice(0, maxMessages)
  let omitted = params.children.length - limited.length
  const blocks: string[] = []
  const attachments: MergeForwardChildAttachment[] = []
  let totalChars = 0

  for (let i = 0; i < limited.length; i += 1) {
    const child = limited[i]!
    const childAttachments = listLarkMessageAttachments(child.msgType, child.bodyContent ?? '')
    const rawText = extractChildMessageText(child, params.botOpenId)
    const text = rawText ? clipText(rawText, maxMessageChars) : null
    const body =
      text ?? (childAttachments.length > 0 ? formatChildAttachmentStub(childAttachments) : null)
    if (!body) {
      continue
    }
    const sender = resolveChildSenderLabel(child, params.names, params.resolveLocalBotName)
    const block = body.includes('\n') ? `${sender}:\n${body}` : `${sender}: ${body}`
    if (blocks.length > 0 && totalChars + block.length + 2 > maxTotalChars) {
      omitted += limited.length - i
      break
    }
    for (const item of childAttachments) {
      attachments.push({ item, messageId: child.messageId })
    }
    blocks.push(block)
    totalChars += block.length + 2
  }

  if (blocks.length === 0) {
    return { text: null, attachments }
  }
  const footer =
    omitted > 0
      ? `\n\n[... ${omitted} more forwarded ${omitted === 1 ? 'message' : 'messages'} omitted]`
      : ''
  return {
    text: `[Forwarded messages]\n\n${blocks.join('\n\n')}${footer}`,
    attachments
  }
}
