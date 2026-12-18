// Typed Telegram Bot API wire models and sanitized error classification.
import type { TelegramInputRichMessage, TelegramRichMessage } from './telegram-rich-types'

export * from './telegram-rich-types'

export type TelegramUser = {
  id: number
  is_bot: boolean
  first_name: string
  last_name?: string
  username?: string
}

export type TelegramBotFullInfo = TelegramUser & {
  can_join_groups?: boolean
  can_read_all_group_messages?: boolean
  supports_inline_queries?: boolean
  has_topics_enabled?: boolean
  allows_users_to_create_topics?: boolean
  has_topic_sidebar?: boolean
}

export type TelegramChatType = 'private' | 'group' | 'supergroup' | 'channel'

export type TelegramChat = {
  id: number
  type: TelegramChatType
  title?: string
  username?: string
  first_name?: string
  last_name?: string
  is_forum?: boolean
}

export type TelegramMessageEntity = {
  type: string
  offset: number
  length: number
  url?: string
  user?: TelegramUser
}

export type TelegramPhotoSize = {
  file_id: string
  file_unique_id: string
  width: number
  height: number
  file_size?: number
}

export type TelegramUserProfilePhotos = {
  total_count: number
  photos: TelegramPhotoSize[][]
}
export type TelegramMediaFile = {
  file_id: string
  file_unique_id: string
  file_name?: string
  mime_type?: string
  file_size?: number
}
export type TelegramDocument = TelegramMediaFile

export type TelegramMessage = {
  message_id: number
  message_thread_id?: number
  from?: TelegramUser
  /** Set when a channel or an anonymous admin speaks, not a person. */
  sender_chat?: TelegramChat
  chat: TelegramChat
  date: number
  edit_date?: number
  is_topic_message?: boolean
  reply_to_message?: TelegramMessage
  quote?: { text: string; position?: number }
  /** Set on a reply to another chat's message, which names none here. */
  external_reply?: unknown
  /** Set on a forwarded message, whose words are someone else's. */
  forward_origin?: {
    sender_user?: TelegramUser
    sender_user_name?: string
    sender_chat?: TelegramChat
    chat?: TelegramChat
  }
  /** Set on a message the sender posted through an inline bot, which wrote its words. */
  via_bot?: TelegramUser
  text?: string
  rich_message?: TelegramRichMessage
  caption?: string
  entities?: TelegramMessageEntity[]
  caption_entities?: TelegramMessageEntity[]
  media_group_id?: string
  /** Set by Orca, not Telegram: every item of a folded album, this one included. */
  album?: TelegramMessage[]
  photo?: TelegramPhotoSize[]
  document?: TelegramDocument
  voice?: TelegramMediaFile
  audio?: TelegramMediaFile
  video?: TelegramMediaFile
  video_note?: TelegramMediaFile
  /** `is_name_implicit`: Telegram named the topic, not the person who made it. */
  forum_topic_created?: { name?: string; is_name_implicit?: true }
  migrate_to_chat_id?: number
  migrate_from_chat_id?: number
}

export type TelegramCallbackQuery = {
  id: string
  from: TelegramUser
  message?: TelegramMessage
  data?: string
}

export type TelegramUpdate = {
  update_id: number
  message?: TelegramMessage
  edited_message?: TelegramMessage
  channel_post?: TelegramMessage
  callback_query?: TelegramCallbackQuery
  /** Set by folding: the updates an album arrived as, in order. */
  albumUpdates?: TelegramUpdate[]
}

export type TelegramWebhookInfo = {
  url: string
  has_custom_certificate?: boolean
  pending_update_count?: number
  last_error_message?: string
}

export type TelegramInlineButtonStyle = 'danger' | 'success' | 'primary'

export type TelegramInlineKeyboardButton = {
  text: string
  callback_data?: string
  url?: string
  style?: TelegramInlineButtonStyle
}

export type TelegramInlineKeyboardMarkup = {
  inline_keyboard: TelegramInlineKeyboardButton[][]
}

export type TelegramChatMember = {
  status: string
  user: TelegramUser
  /** On a `restricted` member only. */
  is_member?: boolean
}

export type TelegramFile = {
  file_id: string
  file_unique_id: string
  file_size?: number
  file_path?: string
}

export type TelegramParseMode = 'HTML'

export type TelegramSendTargetParams = {
  chatId: number | string
  chatType?: TelegramChatType
  messageThreadId?: number
  replyToMessageId?: number
  explicitReply?: boolean
  replyMarkup?: TelegramInlineKeyboardMarkup
  signal?: AbortSignal
}

export type TelegramSendMessageParams = TelegramSendTargetParams & {
  text: string
  parseMode?: TelegramParseMode
  disableWebPagePreview?: boolean
  disableNotification?: boolean
}

export type TelegramSendRichMessageParams = TelegramSendTargetParams & {
  richMessage: TelegramInputRichMessage
  disableNotification?: boolean
  protectContent?: boolean
}

export type TelegramMediaUploadCommon = Omit<TelegramSendTargetParams, 'replyMarkup'> & {
  filename: string
  mimeType?: string
  caption?: string
  parseMode?: TelegramParseMode
  timeoutMs?: number
}

export type TelegramEditMessageTextParams = {
  chatId: number | string
  messageId: number
  text: string
  parseMode?: TelegramParseMode
  replyMarkup?: TelegramInlineKeyboardMarkup
  disableWebPagePreview?: boolean
  signal?: AbortSignal
}

export type TelegramGetUpdatesParams = {
  offset?: number
  limit?: number
  timeout?: number
  allowedUpdates?: readonly string[]
  signal?: AbortSignal
  timeoutMs?: number
}

export type TelegramApiResponse<T> = {
  ok: boolean
  result?: T
  error_code?: number
  description?: string
  parameters?: { retry_after?: number; migrate_to_chat_id?: number }
}

export type TelegramApiErrorKind =
  | 'rate_limit'
  | 'conflict'
  | 'unauthorized'
  | 'entity_parse'
  | 'file_too_large'
  | 'network'
  | 'api_error'

export function redactTelegramTokenFromText(text: string): string {
  return text
    .replace(/bot\d{5,15}:[A-Za-z0-9_-]{20,}/g, 'bot[REDACTED]')
    .replace(/\b\d{5,15}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED]')
}

export function classifyTelegramApiError(
  httpStatus: number,
  errorCode: number | undefined,
  description: string
): TelegramApiErrorKind {
  const code = errorCode ?? httpStatus
  if (httpStatus === 429 || code === 429) {
    return 'rate_limit'
  }
  if (code === 409) {
    return 'conflict'
  }
  if (httpStatus === 401 || code === 401) {
    return 'unauthorized'
  }
  return code === 400 && /can'?t parse entities/i.test(description) ? 'entity_parse' : 'api_error'
}

export class TelegramApiError extends Error {
  readonly method: string
  readonly httpStatus: number
  readonly errorCode: number | undefined
  readonly description: string
  readonly retryAfterSec: number | undefined
  readonly migrateToChatId: number | undefined
  readonly kind: TelegramApiErrorKind
  /** Whether the connection dropped; read by `isRetryableDownloadError`. */
  readonly retryable: boolean

  constructor(params: {
    method: string
    httpStatus: number
    errorCode?: number
    description: string
    retryAfterSec?: number
    migrateToChatId?: number
    kind?: TelegramApiErrorKind
    retryable?: boolean
  }) {
    const safe = redactTelegramTokenFromText(params.description)
    super(`Telegram ${params.method} failed (${params.errorCode ?? params.httpStatus}): ${safe}`)
    this.name = 'TelegramApiError'
    this.method = params.method
    this.httpStatus = params.httpStatus
    this.errorCode = params.errorCode
    this.description = safe
    this.retryAfterSec = params.retryAfterSec
    this.migrateToChatId = params.migrateToChatId
    this.retryable = params.retryable ?? false
    this.kind = params.kind ?? classifyTelegramApiError(params.httpStatus, params.errorCode, safe)
  }

  /** Sending it again won't help. */
  get lasting(): boolean {
    return [400, 401, 403, 404].includes(this.httpStatus)
  }
}
