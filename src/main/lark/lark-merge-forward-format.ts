// Pure selection, provenance mapping, and bounded formatting for Feishu/Lark merge_forward messages.
import { botMemberSource, type Bot } from '../../shared/bot-types'
import type { ConnectorContextItem } from '../../shared/connectors/connector-cloud-contract'
import type { InboundAttachmentItem } from '../external-conversations/connector-inbound-attachments'
import { localSenderRole } from '../local-connectors/admission'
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

const FORWARDED_HEADER = '[Forwarded messages]\n\n'

export type MergeForwardChildAttachment = {
  item: InboundAttachmentItem
  messageId: string
  childIndex: number
}
export type PreparedForwardChild = {
  msg: LarkListedMessage
  text: string | null
  attachments: InboundAttachmentItem[]
}

const parseCreateTime = (v?: string): number | undefined =>
  v && Number.isFinite(Number(v)) ? Number(v) : undefined

export const clipForwardText = (text: string, maxChars: number): string => {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) {
    return trimmed
  }
  return maxChars <= 1
    ? '…'.slice(0, Math.max(0, maxChars))
    : `${trimmed.slice(0, maxChars - 1).trimEnd()}…`
}

const omissionFooter = (omitted: number): string =>
  omitted > 0
    ? `\n\n[... ${omitted} more forwarded ${omitted === 1 ? 'message' : 'messages'} omitted]`
    : ''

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
    if ((aMs === undefined) !== (bMs === undefined)) {
      return aMs !== undefined ? -1 : 1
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
  } catch {}
  return extractLarkMessageText('interactive', content, [])
}

function extractChildMessageText(msg: LarkListedMessage): string | null {
  const content = msg.bodyContent ?? ''
  if (msg.msgType === 'interactive') {
    return extractInteractiveCardText(content)
  }
  const mentions = msg.mentions ?? []
  // Omit botOpenId: forwarded children are quoted messages, not the outer bot invocation.
  let text = extractLarkMessageText(msg.msgType, content, mentions)
  if (!text) {
    return null
  }
  for (const mention of mentions) {
    if (mention.name) {
      const escaped = mention.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      text = text.replace(new RegExp(`${escaped}(?![A-Za-z0-9_])`, 'g'), () => `@${mention.name}`)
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
  return msg.senderType !== 'user'
    ? (resolveLocalBotName?.(id) ?? names.get(id) ?? 'Bot')
    : (names.get(id) ?? id)
}

function formatAttachmentStub(attachments: readonly InboundAttachmentItem[]): string {
  return attachments
    .map((item) => (item.kind === 'image' ? '[image]' : `[${item.kind}: ${item.name}]`))
    .join(' ')
}

export function prepareForwardChildren(
  children: readonly LarkListedMessage[],
  maxMessages = MAX_MERGE_FORWARD_MESSAGES,
  maxMessageChars = MAX_MERGE_FORWARD_MESSAGE_CHARS
): {
  prepared: PreparedForwardChild[]
  omittedByCount: number
  attachments: MergeForwardChildAttachment[]
} {
  const limited = children.slice(0, maxMessages)
  const prepared: PreparedForwardChild[] = []
  const attachments: MergeForwardChildAttachment[] = []
  for (const msg of limited) {
    const childAttachments = listLarkMessageAttachments(msg.msgType, msg.bodyContent ?? '')
    const rawText = extractChildMessageText(msg)
    const text = rawText ? clipForwardText(rawText, maxMessageChars) : null
    if (!text && childAttachments.length === 0) {
      continue
    }
    const childIndex = prepared.length
    prepared.push({ msg, text, attachments: childAttachments })
    for (const item of childAttachments) {
      attachments.push({ item, messageId: msg.messageId, childIndex })
    }
  }
  return { prepared, omittedByCount: children.length - limited.length, attachments }
}

function toQuotedContextItem(
  msg: LarkListedMessage,
  text: string,
  params: {
    app: LarkAppCredential
    bot: Bot
    names: ReadonlyMap<string, string>
    resolveLocalBotName?: (appId: string) => string | undefined
  }
): ConnectorContextItem {
  const id = msg.senderId ?? ''
  if (msg.senderType !== 'user') {
    const botName = id ? (params.resolveLocalBotName?.(id) ?? params.names.get(id)) : undefined
    return { kind: 'bot', ...(botName && botName !== id ? { name: botName } : {}), text }
  }
  const role = id
    ? localSenderRole(params.bot, 'lark', params.app.appId, params.app.ownerOpenId, id)
    : null
  const name = id ? (params.names.get(id) ?? id) : undefined
  return {
    kind: role ? 'earlier' : 'no_access',
    userId: id || 'unknown',
    ...(name ? { name } : {}),
    text
  }
}

/** Builds quoted ConnectorContextItems within a single total character budget covering text + attachment lines. */
export function buildMergeForwardContextItems(params: {
  prepared: readonly PreparedForwardChild[]
  omittedByCount: number
  attachmentLinesByChild: ReadonlyMap<number, readonly string[]>
  representedAttachments?: ReadonlySet<InboundAttachmentItem>
  app: LarkAppCredential
  bot: Bot
  names: ReadonlyMap<string, string>
  resolveLocalBotName?: (appId: string) => string | undefined
  maxTotalChars?: number
}): { items: ConnectorContextItem[]; omitted: number; includedChildIndices: Set<number> } {
  const maxTotalChars = params.maxTotalChars ?? MAX_MERGE_FORWARD_TOTAL_CHARS
  const items: ConnectorContextItem[] = []
  const includedChildIndices = new Set<number>()
  let remaining = maxTotalChars
  let omitted = params.omittedByCount

  for (let i = 0; i < params.prepared.length; i += 1) {
    const child = params.prepared[i]!
    const resolvedLines = params.attachmentLinesByChild.get(i) ?? []
    const unresolved = child.attachments.filter((item) => !params.representedAttachments?.has(item))
    const stub = unresolved.length > 0 ? formatAttachmentStub(unresolved) : ''
    const fullText = [child.text, resolvedLines.join('\n'), stub].filter(Boolean).join('\n\n')
    if (!fullText) {
      continue
    }
    if (remaining <= 0) {
      omitted += params.prepared.length - i
      break
    }
    if (fullText.length > remaining) {
      if (items.length === 0) {
        items.push(toQuotedContextItem(child.msg, clipForwardText(fullText, remaining), params))
        includedChildIndices.add(i)
        omitted += params.prepared.length - i - 1
      } else {
        omitted += params.prepared.length - i
      }
      break
    }
    items.push(toQuotedContextItem(child.msg, fullText, params))
    includedChildIndices.add(i)
    remaining -= fullText.length
  }

  return { items, omitted, includedChildIndices }
}

/** Formats forwarded messages as a single bounded string (for topic history), strictly <= maxTotalChars. */
export function formatMergeForwardBody(params: {
  children: readonly LarkListedMessage[]
  names: ReadonlyMap<string, string>
  resolveLocalBotName?: (appId: string) => string | undefined
  maxMessages?: number
  maxMessageChars?: number
  maxTotalChars?: number
}): string | null {
  const maxTotalChars = params.maxTotalChars ?? MAX_MERGE_FORWARD_TOTAL_CHARS
  const { prepared, omittedByCount } = prepareForwardChildren(
    params.children,
    params.maxMessages ?? MAX_MERGE_FORWARD_MESSAGES,
    params.maxMessageChars ?? MAX_MERGE_FORWARD_MESSAGE_CHARS
  )
  if (prepared.length === 0) {
    return null
  }
  const blocks: string[] = []
  let omitted = omittedByCount
  let bodyChars = 0

  for (let i = 0; i < prepared.length; i += 1) {
    const child = prepared[i]!
    const stub = child.attachments.length > 0 ? formatAttachmentStub(child.attachments) : ''
    const body = [child.text, stub].filter(Boolean).join('\n')
    const sender = resolveChildSenderLabel(child.msg, params.names, params.resolveLocalBotName)
    const block = body.includes('\n') ? `${sender}:\n${body}` : `${sender}: ${body}`
    const remainingAfterThis = prepared.length - i - 1
    const sep = blocks.length > 0 ? 2 : 0
    const nextFooterLen = omissionFooter(omitted + remainingAfterThis).length
    const maxForBlock = maxTotalChars - FORWARDED_HEADER.length - bodyChars - sep - nextFooterLen
    if (block.length <= maxForBlock) {
      blocks.push(block)
      bodyChars += sep + block.length
      continue
    }
    if (blocks.length === 0) {
      const firstBudget = maxTotalChars - FORWARDED_HEADER.length - nextFooterLen
      if (firstBudget <= 0) {
        return clipForwardText(`${FORWARDED_HEADER}${block}`, maxTotalChars)
      }
      blocks.push(clipForwardText(block, firstBudget))
      omitted += remainingAfterThis
    } else {
      omitted += prepared.length - i
    }
    break
  }
  return blocks.length > 0
    ? clipForwardText(
        `${FORWARDED_HEADER}${blocks.join('\n\n')}${omissionFooter(omitted)}`,
        maxTotalChars
      )
    : null
}
