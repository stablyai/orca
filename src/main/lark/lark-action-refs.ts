// Canonical Lark ref parsing/formatting, action dedup UUIDs, and plain-language Feishu error mapping.
import { createHash } from 'node:crypto'
import type { ConnectorActionResponse } from '../../shared/connector-action-contract'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTransientError,
  LarkApiError
} from './lark-http-transport'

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

/** Parses a canonical `lark:<appId>:...` ref into a typed destination; null for bare names or other apps. */
export function parseLarkRef(raw: string): ParsedLarkRef | null {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('lark:')) {
    return null
  }
  const parts = trimmed.split(':').map(dec)
  if (parts.length < 3 || parts[0] !== 'lark' || !parts[1]) {
    return null
  }
  const appId = parts[1]
  if (parts.length === 3 && parts[2] === 'workspace') {
    return { kind: 'workspace', appId }
  }
  if (parts.length === 4 && parts[2] === 'user' && parts[3]) {
    return { kind: 'user', appId, openId: parts[3] }
  }
  if (parts.length === 3 && parts[2]) {
    return { kind: 'chat', appId, chatId: parts[2] }
  }
  if (parts.length === 4 && parts[2] && parts[3]) {
    return parts[3].startsWith('om_')
      ? { kind: 'message', appId, chatId: parts[2], messageId: parts[3] }
      : { kind: 'thread', appId, chatId: parts[2], threadId: parts[3] }
  }
  if (parts.length === 5 && parts[2] && parts[4]) {
    return {
      kind: 'message',
      appId,
      chatId: parts[2],
      ...(parts[3] ? { threadId: parts[3] } : {}),
      messageId: parts[4]
    }
  }
  return null
}

export const formatLarkWorkspaceRef = (appId: string): string => `lark:${enc(appId)}:workspace`
export const formatLarkUserRef = (appId: string, openId: string): string =>
  `lark:${enc(appId)}:user:${enc(openId)}`
export const formatLarkChatRef = (appId: string, chatId: string): string =>
  `lark:${enc(appId)}:${enc(chatId)}`
export const formatLarkMessageRef = (
  appId: string,
  chatId: string,
  messageId: string,
  threadId?: string
): string =>
  threadId
    ? `lark:${enc(appId)}:${enc(chatId)}:${enc(threadId)}:${enc(messageId)}`
    : `lark:${enc(appId)}:${enc(chatId)}::${enc(messageId)}`

/** Feishu requires `uuid` <= 50 ASCII chars; hashes `postId` with an optional step suffix. */
export function larkActionUuid(postId: string | undefined, suffix = ''): string | undefined {
  if (!postId) {
    return undefined
  }
  const digest = createHash('sha256').update(postId).digest('hex').slice(0, 32)
  return suffix ? `act:${digest}:${suffix}` : `act:${digest}`
}

/** Strips any trailing "Nothing sent/changed/deleted." before appending a partial-delivery note. */
export function stripNothingSent(message: string): string {
  return message.replace(/\s*Nothing (?:sent|changed|deleted)\.?/gi, '').trim()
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
  const nothingDone =
    context.verb === 'read'
      ? ''
      : context.verb === 'edit'
        ? ' Nothing changed.'
        : context.verb === 'delete'
          ? ' Nothing deleted.'
          : ' Nothing sent.'
  if (error instanceof LarkApiError) {
    // Check 230002/230027 before isLarkPermissionPendingError: 230027 means not in group / no chat access.
    if (error.code !== null && NOT_IN_CHAT_CODES.has(error.code)) {
      return {
        ok: false,
        refusal: 'not_in_place',
        message: `This bot isn't in${place}. Ask someone to add it to the Feishu / Lark group.${nothingDone}`
      }
    }
    if (isLarkPermissionPendingError(error)) {
      const readHint =
        context.verb === 'read'
          ? 'Reading group history in Feishu / Lark needs admin approval for the im:message.group_msg permission. Ask your owner to approve it in Feishu / Lark settings.'
          : `Feishu / Lark refused this action because the app is missing an approved permission. Ask your owner to approve it in Feishu / Lark settings.${nothingDone}`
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
        message: `Feishu / Lark rate-limited this request.${nothingDone}${wait}`
      }
    }
    if (isLarkAuthError(error)) {
      return {
        ok: false,
        refusal: 'no_permission',
        message: `Feishu / Lark rejected the app credentials or permission. Ask your owner to check the Feishu / Lark app in Orca.${nothingDone}`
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
  const fallback =
    context.verb === 'read'
      ? `Feishu / Lark refused to read${place}.`
      : context.verb === 'edit'
        ? 'Feishu / Lark refused to edit that message. Nothing changed.'
        : context.verb === 'delete'
          ? 'Feishu / Lark refused to delete that message. Nothing deleted.'
          : context.verb === 'react'
            ? 'Feishu / Lark refused that reaction.'
            : `Feishu / Lark refused to ${context.verb} in${place}. Nothing sent.`
  return { ok: false, refusal: 'refused', message: fallback }
}
