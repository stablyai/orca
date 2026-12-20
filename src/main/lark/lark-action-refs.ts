// Canonical Lark ref parsing/formatting, message rendering, and plain-language Feishu error mapping.
import { createHash } from 'node:crypto'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import {
  asLarkRecord,
  asLarkString,
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTransientError,
  LarkApiError
} from './lark-http-transport'
import {
  ATTACHMENT_ONLY_MSG_TYPES,
  extractLarkMessageText,
  parseLarkConversationExternalId,
  parseLarkOwnerOpenIdContainer
} from './lark-message-text'
import type { ReplyTarget } from '../external-conversations/external-conversation-types'
import type { LarkListedMessage } from './lark-rest-client'

const enc = encodeURIComponent
const dec = (segment: string): string => {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

export type ParsedLarkRef =
  | { kind: 'workspace'; appId: string }
  | { kind: 'user'; appId: string; openId: string }
  | { kind: 'chat'; appId: string; chatId: string }
  | { kind: 'thread'; appId: string; chatId: string; threadId: string }
  | { kind: 'message'; appId: string; chatId: string; threadId?: string; messageId: string }

export const formatLarkWorkspaceRef = (appId: string): string => `lark:${enc(appId)}:workspace`
export const formatLarkChatRef = (appId: string, chatId: string): string =>
  `lark:${enc(appId)}:${enc(chatId)}`
export const formatLarkUserRef = (appId: string, openId: string): string =>
  `lark:${enc(appId)}:user:${enc(openId)}`
export const formatLarkThreadRef = (appId: string, chatId: string, threadId: string): string =>
  `lark:${enc(appId)}:${enc(chatId)}:${enc(threadId)}`
export const formatLarkMessageRef = (
  appId: string,
  chatId: string,
  messageId: string,
  threadId?: string
): string => `lark:${enc(appId)}:${enc(chatId)}:${threadId ? enc(threadId) : ''}:${enc(messageId)}`

export function parseLarkRef(raw: string): ParsedLarkRef | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('lark:')) {
    return null
  }
  const parts = trimmed.split(':').map(dec)
  if (parts.length < 3 || parts[0] !== 'lark' || !parts[1] || !parts[2]) {
    return null
  }
  const [, appId, container, fourth, fifth] = parts
  if (container === 'workspace' && parts.length === 3) {
    return { kind: 'workspace', appId }
  }
  if (container === 'user' && parts.length === 4 && fourth) {
    return { kind: 'user', appId, openId: fourth }
  }
  if (parts.length === 3) {
    return { kind: 'chat', appId, chatId: container }
  }
  if (parts.length === 4 && fourth) {
    return fourth.startsWith('om_')
      ? { kind: 'message', appId, chatId: container, messageId: fourth }
      : { kind: 'thread', appId, chatId: container, threadId: fourth }
  }
  if (parts.length === 5 && fifth) {
    return {
      kind: 'message',
      appId,
      chatId: container,
      ...(fourth ? { threadId: fourth } : {}),
      messageId: fifth
    }
  }
  return null
}

/** Deterministic <=50 char Feishu dedup uuid derived from a CLI postId. */
export function larkActionUuid(postId: string | undefined, suffix = ''): string | undefined {
  if (!postId) {
    return undefined
  }
  const digest = createHash('sha256').update(postId).digest('hex').slice(0, 32)
  return suffix ? `act:${digest}:${suffix}` : `act:${digest}`
}

function extractCardInlineText(node: unknown): string {
  const rec = asLarkRecord(node)
  if (!rec) {
    return ''
  }
  const direct =
    asLarkString(rec.content) ??
    asLarkString(rec.text) ??
    asLarkString(asLarkRecord(rec.text)?.content)
  if (direct) {
    return direct
  }
  if (rec.tag === 'at') {
    const name = asLarkString(rec.user_name) ?? asLarkString(rec.user_id)
    return name ? `@${name}` : ''
  }
  return ''
}

function extractInteractiveCardText(raw: string | undefined): string {
  if (!raw) {
    return '[card]'
  }
  try {
    const parsed = asLarkRecord(JSON.parse(raw))
    if (!parsed) {
      return '[card]'
    }
    const lines: string[] = []
    const title =
      asLarkString(parsed.title) ??
      asLarkString(asLarkRecord(asLarkRecord(parsed.header)?.title)?.content)
    if (title?.trim()) {
      lines.push(title.trim())
    }
    const bodyElements = asLarkRecord(parsed.body)?.elements
    const elements = Array.isArray(bodyElements)
      ? bodyElements
      : Array.isArray(parsed.elements)
        ? parsed.elements
        : []
    for (const item of elements) {
      // Feishu im/v1/messages returns interactive card bodies as a 2D array of inline runs.
      if (Array.isArray(item)) {
        const row = item.map(extractCardInlineText).join('').trim()
        if (row) {
          lines.push(row)
        }
        continue
      }
      const text = extractCardInlineText(item).trim()
      if (text) {
        lines.push(text)
      }
    }
    return lines.length > 0 ? lines.join('\n') : '[card]'
  } catch {
    return '[card]'
  }
}

/** Renders a listed Feishu message with mentions decoded, cards extracted, and deleted messages labeled. */
export function formatLarkListedMessage(msg: LarkListedMessage, botOpenId?: string): string {
  if (msg.deleted) {
    return '[deleted message]'
  }
  if (msg.msgType === 'interactive') {
    return extractInteractiveCardText(msg.bodyContent)
  }
  if (ATTACHMENT_ONLY_MSG_TYPES.has(msg.msgType)) {
    return `[${msg.msgType}]`
  }
  const mentions = msg.mentions ?? []
  let text = extractLarkMessageText(msg.msgType, msg.bodyContent ?? '', mentions, botOpenId) ?? ''
  for (const mention of mentions) {
    if (mention.name) {
      const esc = mention.key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      text = text.replace(new RegExp(`${esc}(?![A-Za-z0-9_])`, 'g'), `@${mention.name}`)
    }
  }
  text = text.replace(/<at\b[^>]*>([^<]+)<\/at>/g, '@$1').trim()
  return text || `[${msg.msgType}]`
}

const NOT_IN_CHAT_CODES = new Set([230002, 230027])
const NOT_FOUND_CODES = new Set([230011, 230004])
const EDIT_LIMIT_CODES = new Set([230072, 230073])

/** Maps Feishu Open API failures to plain-language refusals without leaking raw vendor codes. */
export function mapLarkActionError(
  error: unknown,
  context: { verb: string; label?: string; isWrite?: boolean }
): Extract<ConnectorActionResponse, { ok: false }> {
  const place = context.label ? ` ${context.label}` : ' that Feishu / Lark chat'
  if (error instanceof LarkApiError) {
    // Check 230002/230027 before isLarkPermissionPendingError: 230027 means not in group / no chat access.
    if (error.code !== null && NOT_IN_CHAT_CODES.has(error.code)) {
      return {
        ok: false,
        refusal: 'not_in_place',
        message: `This bot isn't in${place}. Ask someone to add it to the Feishu / Lark group. Nothing sent.`
      }
    }
    if (isLarkPermissionPendingError(error)) {
      const readHint =
        context.verb === 'read'
          ? 'Reading group history in Feishu / Lark needs admin approval for the im:message.group_msg permission. Ask your owner to approve it in Feishu / Lark settings.'
          : 'Feishu / Lark refused this action because the app is missing an approved permission. Ask your owner to approve it in Feishu / Lark settings. Nothing sent.'
      return { ok: false, refusal: 'needs_approval', message: readHint }
    }
    if (error.code !== null && EDIT_LIMIT_CODES.has(error.code)) {
      return {
        ok: false,
        refusal: 'edit_limit',
        message: "Feishu / Lark won't edit that message anymore (past its edit limit)."
      }
    }
    if (error.code !== null && NOT_FOUND_CODES.has(error.code)) {
      return {
        ok: false,
        refusal: 'not_found',
        message: "That Feishu / Lark message is gone or can't be accessed."
      }
    }
    if (error.httpStatus === 429 || error.code === 99991400) {
      const wait = error.retryAfterSec ? ` Try again in ${error.retryAfterSec}s.` : ''
      return {
        ok: false,
        refusal: 'rate_limited',
        message: `Feishu / Lark rate-limited this request; nothing sent.${wait}`
      }
    }
    if (isLarkAuthError(error)) {
      return {
        ok: false,
        refusal: 'no_permission',
        message:
          'Feishu / Lark rejected the app credentials or permission. Ask your owner to check the Feishu / Lark app in Orca. Nothing sent.'
      }
    }
  }
  if (context.isWrite && isLarkTransientError(error)) {
    return {
      ok: false,
      refusal: 'post_uncertain',
      message: `Feishu / Lark didn't finish answering, so the ${context.verb} may have gone through. Check${place} before trying again.`
    }
  }
  return {
    ok: false,
    refusal: 'refused',
    message: `Feishu / Lark refused ${context.verb}${place}. Nothing sent.`
  }
}

/** Fast synchronous waking-target match on a parsed Lark ref (zero service/WS imports). */
export function matchesLarkWakingRef(ref: string, wakingTarget: ReplyTarget): boolean {
  if (wakingTarget.key.source !== 'lark') {
    return false
  }
  const waking = parseLarkConversationExternalId(wakingTarget.key.externalId)
  const parsed = parseLarkRef(ref)
  if (!waking || !parsed || parsed.appId !== waking.appId) {
    return false
  }
  const wakingOwner = parseLarkOwnerOpenIdContainer(waking.containerId)
  if (wakingOwner) {
    return parsed.kind === 'user' && parsed.openId === wakingOwner
  }
  if (parsed.kind === 'thread') {
    return parsed.threadId === waking.containerId
  }
  if (parsed.kind === 'chat') {
    return parsed.chatId === waking.containerId
  }
  if (parsed.kind === 'message') {
    return parsed.threadId === waking.containerId || parsed.chatId === waking.containerId
  }
  return false
}
