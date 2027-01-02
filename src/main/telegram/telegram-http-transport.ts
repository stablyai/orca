// Low-level HTTPS JSON, multipart upload, and file download transport for Telegram Bot API.
import { mainSessionFetch } from '../network/main-session-fetch'
import { isRetryableDownloadError } from '../network/transient-download-error'
import { isPrivateTelegramChatId } from './telegram-addressing'
import {
  TelegramApiError,
  redactTelegramTokenFromText,
  type TelegramApiResponse,
  type TelegramChatType
} from './telegram-api-types'
import { errorMessage } from '#shared/errors/error-message'

export const DEFAULT_TELEGRAM_API_BASE_URL = 'https://api.telegram.org'
export const TELEGRAM_API_BASE_URL_ENV = 'ORCA_TELEGRAM_API_BASE_URL'
export const TELEGRAM_MAX_INBOUND_FILE_BYTES = 20 * 1024 * 1024
export const DEFAULT_TELEGRAM_REQUEST_TIMEOUT_MS = 30_000
export const TELEGRAM_UPLOAD_TIMEOUT_MS = 120_000

export type TelegramFetchFn = (input: string | URL, init?: RequestInit) => Promise<Response>

export type TelegramReplyParameters = {
  message_id: number
  allow_sending_without_reply?: true
}

/** Private chats omit quote-replies unless `explicitReply` is set (refused when that message is gone,
 *  unless 'if_present'). */
export function buildTelegramReplyParameters(params: {
  chatId: number | string
  chatType?: TelegramChatType
  replyToMessageId?: number
  explicitReply?: boolean | 'if_present'
}): TelegramReplyParameters | undefined {
  if (params.replyToMessageId === undefined) {
    return undefined
  }
  if (params.explicitReply === true) {
    return { message_id: params.replyToMessageId }
  }
  const isPrivate =
    params.chatType !== undefined
      ? params.chatType === 'private'
      : isPrivateTelegramChatId(params.chatId)
  return isPrivate && !params.explicitReply
    ? undefined
    : { message_id: params.replyToMessageId, allow_sending_without_reply: true }
}

export function resolveTelegramApiBaseUrl(explicit?: string): string {
  const raw = (explicit ?? process.env[TELEGRAM_API_BASE_URL_ENV] ?? DEFAULT_TELEGRAM_API_BASE_URL)
    .trim()
    .replace(/\/+$/, '')
  return raw || DEFAULT_TELEGRAM_API_BASE_URL
}

function combinedSignal(callerSignal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs)
  return callerSignal ? AbortSignal.any([callerSignal, timeout]) : timeout
}

/** Aborts once nothing has arrived for `timeoutMs`; each `onData` restarts the wait. */
function stallSignal(callerSignal: AbortSignal | undefined, timeoutMs: number) {
  const stalled = new AbortController()
  const timer = setTimeout(
    () => stalled.abort(new DOMException('The download stalled.', 'TimeoutError')),
    timeoutMs
  )
  timer.unref()
  return {
    signal: callerSignal ? AbortSignal.any([callerSignal, stalled.signal]) : stalled.signal,
    onData: () => void timer.refresh(),
    stop: () => clearTimeout(timer)
  }
}

function networkError(method: string, thrown: unknown, signal: AbortSignal): TelegramApiError {
  // Electron reports a timeout partway through a body as a dropped connection.
  const error = signal.aborted ? signal.reason : thrown
  const message = errorMessage(error)
  return new TelegramApiError({
    method,
    httpStatus: 0,
    description: redactTelegramTokenFromText(message || 'Network request failed'),
    kind: 'network',
    retryable: isRetryableDownloadError(error)
  })
}

function downloadTooLargeError(): TelegramApiError {
  return new TelegramApiError({
    method: 'downloadFile',
    httpStatus: 413,
    description: 'File exceeds Telegram 20 MB bot download limit.',
    kind: 'file_too_large'
  })
}

export class TelegramHttpTransport {
  private readonly token: string
  private readonly baseUrl: string
  private readonly fetchFn: TelegramFetchFn
  private readonly defaultTimeoutMs: number

  constructor(options: {
    token: string
    apiBaseUrl?: string
    fetchFn?: TelegramFetchFn
    requestTimeoutMs?: number
  }) {
    this.token = options.token.trim()
    this.baseUrl = resolveTelegramApiBaseUrl(options.apiBaseUrl)
    this.fetchFn = options.fetchFn ?? mainSessionFetch
    this.defaultTimeoutMs = options.requestTimeoutMs ?? DEFAULT_TELEGRAM_REQUEST_TIMEOUT_MS
  }

  callJson<T>(
    method: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<T> {
    return this.execute(
      method,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal
      },
      timeoutMs
    )
  }

  callMultipart<T>(
    method: 'sendPhoto' | 'sendDocument',
    fieldName: 'photo' | 'document',
    bytes: Uint8Array | Blob,
    params: {
      chatId: number | string
      chatType?: TelegramChatType
      filename: string
      mimeType?: string
      caption?: string
      parseMode?: 'HTML'
      messageThreadId?: number
      replyToMessageId?: number
      disableNotification?: boolean
      explicitReply?: boolean
      signal?: AbortSignal
      timeoutMs?: number
    }
  ): Promise<T> {
    const form = new FormData()
    form.append('chat_id', String(params.chatId))
    if (params.caption !== undefined) {
      form.append('caption', params.caption)
    }
    if (params.parseMode) {
      form.append('parse_mode', params.parseMode)
    }
    if (params.messageThreadId !== undefined) {
      form.append('message_thread_id', String(params.messageThreadId))
    }
    if (params.disableNotification) {
      form.append('disable_notification', 'true')
    }
    const replyParameters = buildTelegramReplyParameters(params)
    if (replyParameters !== undefined) {
      form.append('reply_parameters', JSON.stringify(replyParameters))
    }
    const blob =
      bytes instanceof Blob
        ? bytes
        : new Blob([Buffer.from(bytes)], { type: params.mimeType ?? 'application/octet-stream' })
    form.append(fieldName, blob, params.filename)
    return this.callFormData(method, form, params.signal, params.timeoutMs)
  }

  callFormData<T>(
    method: string,
    form: FormData,
    signal?: AbortSignal,
    timeoutMs?: number
  ): Promise<T> {
    return this.execute(method, { method: 'POST', body: form, signal }, timeoutMs)
  }

  /**
   * At most `maxBytes` (the Bot API's 20 MB by default); a larger file throws file_too_large.
   * The timeout only covers a stall, so the caller's `signal` must bound the whole download.
   */
  async downloadFile(
    filePath: string,
    signal?: AbortSignal,
    maxBytes = TELEGRAM_MAX_INBOUND_FILE_BYTES
  ): Promise<Uint8Array> {
    const clean = filePath.replace(/^\/+/, '')
    if (!clean || /\.\.|%2e/i.test(clean)) {
      throw new TelegramApiError({
        method: 'downloadFile',
        httpStatus: 400,
        description: 'Invalid Telegram file path.'
      })
    }
    const url = `${this.baseUrl}/file/bot${this.token}/${clean}`
    const stall = stallSignal(signal, this.defaultTimeoutMs)
    try {
      let response: Response
      try {
        response = await this.fetchFn(url, {
          method: 'GET',
          redirect: 'error',
          signal: stall.signal
        })
      } catch (error) {
        if (signal?.aborted) {
          throw error
        }
        throw networkError('downloadFile', error, stall.signal)
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new TelegramApiError({
          method: 'downloadFile',
          httpStatus: response.status,
          description: `HTTP ${response.status}`
        })
      }
      const contentLength = Number(response.headers.get('content-length') ?? '0')
      if (contentLength > maxBytes) {
        await response.body?.cancel().catch(() => undefined)
        throw downloadTooLargeError()
      }
      stall.onData()
      return await readBoundedResponse(
        response,
        Math.min(maxBytes, TELEGRAM_MAX_INBOUND_FILE_BYTES),
        stall,
        signal
      )
    } finally {
      stall.stop()
    }
  }

  private async execute<T>(method: string, init: RequestInit, timeoutMs?: number): Promise<T> {
    const url = `${this.baseUrl}/bot${this.token}/${method}`
    const callerSignal = init.signal ?? undefined
    const effectiveSignal = combinedSignal(callerSignal, timeoutMs ?? this.defaultTimeoutMs)
    let response: Response
    let raw: unknown
    try {
      response = await this.fetchFn(url, { ...init, signal: effectiveSignal })
      // Only a malformed body is an API error; a failed or cancelled read is not.
      raw = await response.json().catch((error: unknown) => {
        if (error instanceof SyntaxError) {
          return null
        }
        throw error
      })
    } catch (error) {
      if (callerSignal?.aborted) {
        throw error
      }
      throw networkError(method, error, effectiveSignal)
    }
    const payload = isTelegramApiResponse<T>(raw) ? raw : null
    if (!response.ok || !payload || !payload.ok || payload.result === undefined) {
      throw new TelegramApiError({
        method,
        httpStatus: response.status,
        errorCode: payload?.error_code,
        description: payload?.description ?? `HTTP ${response.status}`,
        retryAfterSec: payload?.parameters?.retry_after,
        migrateToChatId: payload?.parameters?.migrate_to_chat_id
      })
    }
    return payload.result
  }
}

async function readBoundedResponse(
  response: Response,
  maxBytes: number,
  stall: ReturnType<typeof stallSignal>,
  callerSignal?: AbortSignal
): Promise<Uint8Array> {
  if (!response.body) {
    return new Uint8Array(0)
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (value.byteLength > 0) {
        stall.onData()
      }
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw downloadTooLargeError()
      }
      chunks.push(value)
    }
  } catch (error) {
    if (error instanceof TelegramApiError || callerSignal?.aborted) {
      throw error
    }
    throw networkError('downloadFile', error, stall.signal)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

function isTelegramApiResponse<T>(value: unknown): value is TelegramApiResponse<T> {
  return (
    typeof value === 'object' && value !== null && 'ok' in value && typeof value.ok === 'boolean'
  )
}
