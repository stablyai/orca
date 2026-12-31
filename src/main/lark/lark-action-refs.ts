// Canonical Lark ref parsing/formatting, action dedup UUIDs, mention normalization, and error mapping.
import { createHash } from 'node:crypto'
import type { ConnectorActionResponse } from '#shared/connector-action-contract'
import {
  isLarkAuthError,
  isLarkPermissionPendingError,
  isLarkTransientError,
  LarkApiError
} from './lark-http-transport'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'

const enc = encodeURIComponent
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
  const parts = trimmed.split(':').map(decodeURIComponentOrOriginal)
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
export const formatLarkThreadRef = (appId: string, chatId: string, threadId: string): string =>
  `${formatLarkChatRef(appId, chatId)}:${enc(threadId)}`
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

// Code comes first, so a tag inside it stays as written; Lark mentions nobody there.
const LARK_CODE_OR_AT_TAG_RE =
  /```[^]*?```|(`+)(?!`)[^\n]*?[^`\n]\1(?!`)|<at\s+(user_id|ids?)=["']?([^"'\s<>]+)["']?[^<>]*>([^<]*)<\/at>/gi

/**
 * Resolves a card's `<at id=ou_...></at>` tags to `@Name`. The ids are the sending app's own, so a tag
 * goes by its place among the message's mentions, which hold ours, and by its id if the two don't line up.
 */
export function resolveLarkCardMentions(
  text: string,
  mentions: readonly { openId?: string; name?: string }[],
  names?: ReadonlyMap<string, string>,
  formatName?: (name: string, offset: number) => string
): string {
  const isAll = (id: string) => id.toLowerCase() === 'all'
  // A single ids tag occupies one place per person in Lark's mention list.
  const ids = [...text.matchAll(LARK_CODE_OR_AT_TAG_RE)].flatMap(([, , field, value]) => {
    if (!value || isAll(value)) {
      return []
    }
    return field.toLowerCase() === 'ids' ? value.split(',') : [value]
  })
  const seen = new Map<string, string | undefined>()
  const aligned =
    ids.length === mentions.length &&
    ids.every((id, index) => {
      const openId = mentions[index]?.openId
      if (!id || (seen.has(id) && seen.get(id) !== openId)) {
        return false
      }
      seen.set(id, openId)
      return true
    })
  let place = 0
  const resolveName = (id: string) => {
    const mention = aligned ? mentions[place++] : undefined
    return (mention?.name || names?.get(id))?.trim()
  }
  return text.replace(
    LARK_CODE_OR_AT_TAG_RE,
    (match, _ticks, field, value: string | undefined, inner, offset) => {
      if (!value) {
        return match
      }
      if (isAll(value)) {
        return '@all'
      }
      if (field.toLowerCase() === 'ids') {
        // Consume the entire group even when one label is missing, so the next tag stays aligned.
        const labels = value.split(',').map(resolveName)
        if (!labels.every(Boolean)) {
          return match
        }
        const name = labels.join(' @')
        return `@${formatName?.(name, offset) ?? name}`
      }
      const resolved = resolveName(value)
      const name = resolved ? (formatName?.(resolved, offset) ?? resolved) : inner.trim()
      return name ? `@${name}` : match
    }
  )
}

/** Strips any trailing "Nothing sent/changed/deleted." before appending a partial-delivery note. */
export function stripNothingSent(message: string): string {
  return message
    .trim()
    .replace(
      /(?:^|\s)Nothing (?:sent|changed|deleted)\.?(?=$| Try again in \d+(?:\.\d+)?s\.$)/i,
      ''
    )
    .trim()
}

const NOT_IN_CHAT_CODES = new Set([230002, 230027])
const NOT_FOUND_CODES = new Set([230011, 230004])
const UNKNOWN_REACTION_CODE = 231001
const EDIT_LIMIT_CODES = new Set([230072, 230073])
/** The group's settings refuse the message, such as a tag for everyone where only admins may use it. */
export const isLarkGroupSettingsRefusal = (error: unknown): boolean =>
  error instanceof LarkApiError && error.code === 230018
const PIN_REFUSALS: ReadonlyMap<number | null, string> = new Map([
  [230046, 'Only the owner and admins of that Feishu / Lark group can pin messages.'],
  [
    230027,
    "Feishu / Lark doesn't let this bot pin there. It can refuse pins in groups with people from outside the company."
  ],
  [230054, 'Feishu / Lark pins no message of that kind.']
])

export const NO_SUCH_LARK_REACTION =
  'Feishu / Lark has no such reaction. Try 👍 👎 ❤️ 🎉 🔥 💯 or a Feishu reaction name.'

const VERB_COPY: Readonly<
  Record<string, { nothingDone: string; fallback: (place: string) => string }>
> = {
  read: { nothingDone: '', fallback: (place) => `Feishu / Lark refused to read${place}.` },
  edit: {
    nothingDone: ' Nothing changed.',
    fallback: () => 'Feishu / Lark refused to edit that message. Nothing changed.'
  },
  delete: {
    nothingDone: ' Nothing deleted.',
    fallback: () => 'Feishu / Lark refused to delete that message. Nothing deleted.'
  },
  pin: {
    nothingDone: ' Nothing changed.',
    fallback: () => 'Feishu / Lark refused to change that pin. Nothing changed.'
  },
  react: { nothingDone: ' Nothing sent.', fallback: () => 'Feishu / Lark refused that reaction.' }
}

/** Maps Feishu Open API failures to plain-language refusals without leaking raw vendor codes. */
export function mapLarkActionError(
  error: unknown,
  context: { verb: string; label?: string; isWrite?: boolean; everyone?: boolean }
): Extract<ConnectorActionResponse, { ok: false }> {
  const place = context.label ? ` ${context.label}` : ' that Feishu / Lark chat'
  const copy = VERB_COPY[context.verb] ?? {
    nothingDone: ' Nothing sent.',
    fallback: (p: string) => `Feishu / Lark refused to ${context.verb} in${p}. Nothing sent.`
  }
  const { nothingDone } = copy
  if (error instanceof LarkApiError) {
    const pinRefusal = context.verb === 'pin' ? PIN_REFUSALS.get(error.code) : undefined
    if (pinRefusal) {
      return { ok: false, refusal: 'refused', message: `${pinRefusal}${nothingDone}` }
    }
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
    if (context.everyone && isLarkGroupSettingsRefusal(error)) {
      return {
        ok: false,
        refusal: 'refused',
        message: `That group's settings don't allow this post: it may let only its owner and admins notify everyone. Post without --everyone, or ask them to allow it.${nothingDone}`
      }
    }
    if (error.code === UNKNOWN_REACTION_CODE) {
      return { ok: false, refusal: 'invalid_args', message: NO_SUCH_LARK_REACTION }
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
  return { ok: false, refusal: 'refused', message: copy.fallback(place) }
}
