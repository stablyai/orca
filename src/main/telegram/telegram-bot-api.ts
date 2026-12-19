// Zero-dependency fetch client for the Telegram Bot API.
import {
  TelegramApiError,
  type TelegramBotFullInfo,
  type TelegramChatMember,
  type TelegramChatType,
  type TelegramEditMessageTextParams,
  type TelegramFile,
  type TelegramGetUpdatesParams,
  type TelegramMessage,
  type TelegramSendMessageDraftHtmlParams,
  type TelegramSendMessageDraftParams,
  type TelegramSendMessageHtmlParams,
  type TelegramSendMessageParams,
  type TelegramSetMySettingsParams,
  type TelegramUpdate,
  type TelegramUserProfilePhotos,
  type TelegramWebhookInfo
} from './telegram-api-types'
import { buildSendMessageDraftPayload } from './telegram-draft-preview'
import {
  buildTelegramReplyParameters,
  DEFAULT_TELEGRAM_REQUEST_TIMEOUT_MS,
  TelegramHttpTransport,
  type TelegramFetchFn
} from './telegram-http-transport'
import { buildSetMyProfilePhotoForm } from './telegram-profile-photo-payload'

export {
  buildTelegramReplyParameters,
  DEFAULT_TELEGRAM_API_BASE_URL,
  TELEGRAM_API_BASE_URL_ENV,
  TELEGRAM_MAX_INBOUND_FILE_BYTES,
  TELEGRAM_UPLOAD_TIMEOUT_MS,
  resolveTelegramApiBaseUrl,
  type TelegramReplyParameters
} from './telegram-http-transport'

export const TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES = 10 * 1024 * 1024
export const TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES = 50 * 1024 * 1024
export const TELEGRAM_SET_MY_SETTINGS_TIMEOUT_MS = 5_000

export type TelegramParseMode = 'HTML'

export type TelegramBotApiClientOptions = {
  token: string
  apiBaseUrl?: string
  fetchFn?: TelegramFetchFn
  requestTimeoutMs?: number
}

type TelegramMediaUploadCommon = {
  chatId: number | string
  chatType?: TelegramChatType
  filename: string
  mimeType?: string
  caption?: string
  parseMode?: TelegramParseMode
  messageThreadId?: number
  replyToMessageId?: number
  signal?: AbortSignal
  timeoutMs?: number
}

function stripUndefined(obj: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== undefined))
}

function uploadLimitError(method: 'sendPhoto' | 'sendDocument', label: string): TelegramApiError {
  return new TelegramApiError({
    method,
    httpStatus: 413,
    description: label,
    kind: 'file_too_large'
  })
}

export class TelegramBotApiClient {
  private readonly transport: TelegramHttpTransport

  constructor(options: TelegramBotApiClientOptions) {
    this.transport = new TelegramHttpTransport(options)
  }

  getMe(signal?: AbortSignal): Promise<TelegramBotFullInfo> {
    return this.transport.callJson('getMe', {}, signal)
  }

  setMySettings(params: TelegramSetMySettingsParams): Promise<boolean> {
    return this.transport.callJson(
      'setMySettings',
      stripUndefined({
        can_read_all_group_messages: params.canReadAllGroupMessages,
        has_topics_enabled: params.hasTopicsEnabled,
        allows_users_to_create_topics: params.allowsUsersToCreateTopics,
        has_topic_sidebar: params.hasTopicSidebar
      }),
      params.signal,
      params.timeoutMs
    )
  }

  getWebhookInfo(signal?: AbortSignal): Promise<TelegramWebhookInfo> {
    return this.transport.callJson('getWebhookInfo', {}, signal)
  }

  deleteWebhook(dropPendingUpdates = false, signal?: AbortSignal): Promise<boolean> {
    return this.transport.callJson(
      'deleteWebhook',
      { drop_pending_updates: dropPendingUpdates },
      signal
    )
  }

  getUpdates(params: TelegramGetUpdatesParams): Promise<TelegramUpdate[]> {
    const timeoutMs =
      params.timeoutMs ??
      Math.max(DEFAULT_TELEGRAM_REQUEST_TIMEOUT_MS, ((params.timeout ?? 0) + 15) * 1000)
    return this.transport.callJson(
      'getUpdates',
      stripUndefined({
        offset: params.offset,
        limit: params.limit,
        timeout: params.timeout,
        allowed_updates: params.allowedUpdates ? [...params.allowedUpdates] : undefined
      }),
      params.signal,
      timeoutMs
    )
  }

  sendMessage(params: TelegramSendMessageParams): Promise<TelegramMessage> {
    return this.transport.callJson(
      'sendMessage',
      stripUndefined({
        chat_id: params.chatId,
        text: params.text,
        parse_mode: params.parseMode,
        message_thread_id: params.messageThreadId,
        reply_parameters: buildTelegramReplyParameters(params),
        reply_markup: params.replyMarkup,
        link_preview_options: params.disableWebPagePreview ? { is_disabled: true } : undefined
      }),
      params.signal
    )
  }

  private async withHtmlFallback<T>(run: (html: boolean) => Promise<T>): Promise<T> {
    try {
      return await run(true)
    } catch (error) {
      if (error instanceof TelegramApiError && error.kind === 'entity_parse') {
        return run(false)
      }
      throw error
    }
  }

  sendMessageWithHtmlFallback(params: TelegramSendMessageHtmlParams): Promise<TelegramMessage> {
    return this.withHtmlFallback((html) =>
      this.sendMessage({
        ...params,
        text: html ? params.html : params.plainFallback,
        ...(html ? { parseMode: 'HTML' } : {})
      })
    )
  }

  sendMessageDraft(params: TelegramSendMessageDraftParams): Promise<boolean> {
    try {
      const payload = buildSendMessageDraftPayload(params)
      return this.transport.callJson('sendMessageDraft', payload, params.signal)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  sendMessageDraftWithHtmlFallback(params: TelegramSendMessageDraftHtmlParams): Promise<boolean> {
    return this.withHtmlFallback((html) =>
      this.sendMessageDraft({
        ...params,
        text: html ? params.html : params.plainFallback,
        ...(html ? { parseMode: 'HTML' } : {})
      })
    )
  }

  editMessageText(params: TelegramEditMessageTextParams): Promise<TelegramMessage | boolean> {
    return this.transport.callJson(
      'editMessageText',
      stripUndefined({
        chat_id: params.chatId,
        message_id: params.messageId,
        text: params.text,
        parse_mode: params.parseMode,
        reply_markup: params.replyMarkup,
        link_preview_options: params.disableWebPagePreview ? { is_disabled: true } : undefined
      }),
      params.signal
    )
  }

  deleteMessage(params: {
    chatId: number | string
    messageId: number
    signal?: AbortSignal
  }): Promise<boolean> {
    return this.transport.callJson(
      'deleteMessage',
      { chat_id: params.chatId, message_id: params.messageId },
      params.signal
    )
  }

  answerCallbackQuery(params: {
    callbackQueryId: string
    text?: string
    showAlert?: boolean
    signal?: AbortSignal
  }): Promise<boolean> {
    return this.transport.callJson(
      'answerCallbackQuery',
      stripUndefined({
        callback_query_id: params.callbackQueryId,
        text: params.text?.slice(0, 200),
        show_alert: params.showAlert || undefined
      }),
      params.signal
    )
  }

  setMessageReaction(p: {
    chatId: number | string
    messageId: number
    emoji?: string
    signal?: AbortSignal
    timeoutMs?: number
  }): Promise<boolean> {
    const reaction = p.emoji ? [{ type: 'emoji', emoji: p.emoji }] : []
    const body = { chat_id: p.chatId, message_id: p.messageId, reaction }
    const ms = p.timeoutMs ?? (p.emoji ? undefined : 5_000)
    return this.transport.callJson('setMessageReaction', body, p.signal, ms)
  }

  sendChatAction(params: {
    chatId: number | string
    action: 'typing' | 'upload_document' | 'upload_photo'
    messageThreadId?: number
    signal?: AbortSignal
  }): Promise<boolean> {
    return this.transport.callJson(
      'sendChatAction',
      stripUndefined({
        chat_id: params.chatId,
        action: params.action,
        message_thread_id: params.messageThreadId
      }),
      params.signal
    )
  }

  sendPhoto(
    params: TelegramMediaUploadCommon & { photo: Uint8Array | Blob }
  ): Promise<TelegramMessage> {
    const size = params.photo instanceof Blob ? params.photo.size : params.photo.byteLength
    if (size > TELEGRAM_MAX_OUTBOUND_PHOTO_BYTES) {
      return Promise.reject(uploadLimitError('sendPhoto', 'Photo exceeds Telegram 10 MB limit.'))
    }
    return this.transport.callMultipart('sendPhoto', 'photo', params.photo, params)
  }

  sendDocument(
    params: TelegramMediaUploadCommon & { document: Uint8Array | Blob }
  ): Promise<TelegramMessage> {
    const size = params.document instanceof Blob ? params.document.size : params.document.byteLength
    if (size > TELEGRAM_MAX_OUTBOUND_DOCUMENT_BYTES) {
      return Promise.reject(
        uploadLimitError('sendDocument', 'Document exceeds Telegram 50 MB limit.')
      )
    }
    return this.transport.callMultipart('sendDocument', 'document', params.document, params)
  }

  getFile = (fileId: string, signal?: AbortSignal): Promise<TelegramFile> =>
    this.transport.callJson('getFile', { file_id: fileId }, signal)

  downloadFile = (filePath: string, signal?: AbortSignal, maxBytes?: number): Promise<Uint8Array> =>
    this.transport.downloadFile(filePath, signal, maxBytes)

  getChatAdministrators = (
    chatId: number | string,
    signal?: AbortSignal
  ): Promise<TelegramChatMember[]> =>
    this.transport.callJson('getChatAdministrators', { chat_id: chatId }, signal)

  getUserProfilePhotos(params: {
    userId: number
    offset?: number
    limit?: number
    signal?: AbortSignal
  }): Promise<TelegramUserProfilePhotos> {
    return this.transport.callJson(
      'getUserProfilePhotos',
      stripUndefined({
        user_id: params.userId,
        offset: params.offset,
        limit: params.limit
      }),
      params.signal
    )
  }

  setMyProfilePhoto(params: {
    photo: Uint8Array
    filename?: string
    signal?: AbortSignal
  }): Promise<boolean> {
    let form: FormData
    try {
      form = buildSetMyProfilePhotoForm(params.photo, params.filename)
    } catch (error) {
      return Promise.reject(error)
    }
    return this.transport.callFormData('setMyProfilePhoto', form, params.signal)
  }
}
