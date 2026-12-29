import { createWriteStream, openAsBlob } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/** The few parts of Telegram's answers that the plugin reads. */
export type User = {
  id: number
  is_bot: boolean
  first_name: string
  last_name?: string
  username?: string
}
export type Room = { id: number; type: string; title?: string; first_name?: string }
export type Entity = { type: string; offset: number; length: number; url?: string; user?: User }
type Media = { file_id: string; file_name?: string; file_size?: number }
type Origin = {
  sender_user?: User
  sender_user_name?: string
  sender_chat?: Room
  chat?: Room
}
export type Message = {
  message_id: number
  message_thread_id?: number
  is_topic_message?: boolean
  from?: User
  sender_chat?: Room
  chat: Room
  date: number
  text?: string
  caption?: string
  entities?: Entity[]
  caption_entities?: Entity[]
  media_group_id?: string
  reply_to_message?: Message
  quote?: { text: string }
  external_reply?: { origin?: Origin }
  forward_origin?: Origin
  via_bot?: User
  photo?: Media[]
  document?: Media
  voice?: Media
  audio?: Media
  video?: Media
  video_note?: Media
  migrate_to_chat_id?: number
  migrate_from_chat_id?: number
}
export type Update = {
  update_id: number
  message?: Message
  callback_query?: { id: string; from: User; message?: Message; data?: string }
}

type Answer<T> =
  | { ok: true; result: T }
  | {
      ok: false
      description: string
      error_code: number
      parameters?: { retry_after?: number; migrate_to_chat_id?: number }
    }

export class ApiError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly retryAfterMs?: number,
    readonly movedTo?: number
  ) {
    super(message)
  }
}

const NEVER_SENT = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH'
])

export function neverSent(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : undefined
  return cause instanceof Error && 'code' in cause && NEVER_SENT.has(String(cause.code))
}

const SERVER = 'https://api.telegram.org'

export class TelegramApi {
  constructor(private readonly token: string) {}

  async call<T>(
    method: string,
    params: Record<string, unknown> = {},
    {
      signal,
      file
    }: { signal?: AbortSignal; file?: { field: string; name: string; path: string } } = {}
  ): Promise<T> {
    let body: string | FormData = JSON.stringify(params)
    if (file) {
      body = new FormData()
      for (const [key, value] of Object.entries(params)) {
        if (value !== undefined) {
          body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
        }
      }
      body.set(file.field, await openAsBlob(file.path), file.name)
    }
    const response = await fetch(`${SERVER}/bot${this.token}/${method}`, {
      method: 'POST',
      body,
      ...(file ? {} : { headers: { 'Content-Type': 'application/json' } }),
      signal
    })
    const answer = (await response.json().catch(() => null)) as Answer<T> | null
    if (!answer?.ok) {
      const { retry_after: wait, migrate_to_chat_id: movedTo } = answer?.parameters ?? {}
      throw new ApiError(
        answer?.description ?? `Telegram answered with ${response.status}`,
        answer?.error_code ?? response.status,
        wait && wait * 1000,
        movedTo
      )
    }
    return answer.result
  }

  /** False when the file is larger. */
  async download(
    { id, path, maxBytes }: { id: string; path: string; maxBytes: number },
    signal: AbortSignal
  ): Promise<boolean> {
    const file = await this.call<{ file_path: string; file_size?: number }>(
      'getFile',
      { file_id: id },
      { signal }
    )
    if ((file.file_size ?? 0) > maxBytes) {
      return false
    }
    const response = await fetch(`${SERVER}/file/bot${this.token}/${file.file_path}`, { signal })
    if (!response.ok || !response.body) {
      throw new ApiError(`Telegram answered with ${response.status}`, response.status)
    }
    let bytes = 0
    let isWhole = true
    const limited = async function* (parts: AsyncIterable<Uint8Array>) {
      for await (const part of parts) {
        bytes += part.length
        if (bytes > maxBytes) {
          isWhole = false
          return
        }
        yield part
      }
    }
    await pipeline(Readable.fromWeb(response.body as never), limited, createWriteStream(path))
    return isWhole
  }
}
