import { createWriteStream, openAsBlob } from 'node:fs'
import { pipeline } from 'node:stream/promises'

/** The few parts of a Mattermost post that the plugin reads. */
export type Post = {
  id: string
  channel_id: string
  user_id: string
  root_id: string
  message: string
  type: string
  create_at: number
  delete_at: number
  props?: Record<string, unknown> | null
  metadata?: {
    files?: { id: string; name: string }[]
    embeds?: { type: string; data?: { post?: Post } }[]
  }
}
export type User = {
  id: string
  username: string
  nickname?: string
  first_name?: string
  last_name?: string
  is_bot?: boolean
}
export type Channel = { id: string; type: string; display_name: string; last_post_at: number }

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly id: string,
    readonly retryAfterMs?: number
  ) {
    super(message)
  }
}

/** Codes of a request that never reached the server. */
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

export class MattermostApi {
  readonly origin: string

  constructor(
    server: string,
    private readonly token: string
  ) {
    const address = /^https?:\/\//i.test(server) ? server : `https://${server}`
    this.origin = address.replace(/\/+$/, '')
  }

  async call<T>(
    path: string,
    options: { method?: string; body?: unknown; signal?: AbortSignal } = {}
  ): Promise<T> {
    const answer = await (await this.fetch(path, options)).json().catch(() => null)
    if (answer === null) {
      throw new ApiError('this is not a Mattermost server.', 200, '')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names what this path of Mattermost's API returns.
    return answer as T
  }

  /** False when the file has more than `maxBytes`. */
  async download(
    { id, path, maxBytes }: { id: string; path: string; maxBytes: number },
    signal: AbortSignal
  ): Promise<boolean> {
    const { body, headers } = await this.fetch(`/files/${id}`, { signal })
    if (!body || Number(headers.get('Content-Length')) > maxBytes) {
      await body?.cancel()
      return false
    }
    await pipeline(body, createWriteStream(path), { signal })
    return true
  }

  /** Resolves to the id for a post. */
  async upload(
    channel: string,
    file: { name: string; path: string },
    signal: AbortSignal
  ): Promise<string> {
    const form = new FormData()
    form.append('channel_id', channel)
    form.append('files', await openAsBlob(file.path), file.name)
    const { file_infos } = await this.call<{ file_infos: { id: string }[] }>('/files', {
      body: form,
      signal
    })
    return file_infos[0]!.id
  }

  private async fetch(
    path: string,
    options: { method?: string; body?: unknown; signal?: AbortSignal }
  ): Promise<Response> {
    const isForm = options.body instanceof FormData
    const response = await fetch(`${this.origin}/api/v4${path}`, {
      method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
      headers: {
        Authorization: `Bearer ${this.token}`,
        ...(isForm ? {} : { 'Content-Type': 'application/json' })
      },
      body: options.body instanceof FormData ? options.body : JSON.stringify(options.body),
      signal: options.signal
    })
    if (!response.ok) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Mattermost answers every error like this.
      const answer = (await response.json().catch(() => null)) as Partial<
        Record<string, string>
      > | null
      const seconds = Number(
        response.headers.get('Retry-After') ?? response.headers.get('X-Ratelimit-Reset')
      )
      throw new ApiError(
        answer?.message ?? `Mattermost answered ${response.status}`,
        response.status,
        answer?.id ?? '',
        seconds > 0 ? seconds * 1000 : undefined
      )
    }
    return response
  }

  /** Resolves once the server took the token; `onLost` runs at most once, and never after `close`. */
  listen(
    signal: AbortSignal,
    on: { posted: (post: Post) => void; lost: () => void }
  ): Promise<{ close(): void }> {
    const socket = new WebSocket(`${this.origin.replace(/^http/i, 'ws')}/api/v4/websocket`)
    let seq = 1
    let alive = true
    let isOver = false
    let resolve: (open: { close(): void }) => void
    let reject: (error: Error) => void
    const opened = new Promise<{ close(): void }>((yes, no) => {
      resolve = yes
      reject = no
    })
    const end = (isLost: boolean): void => {
      if (isOver) {
        return
      }
      isOver = true
      clearInterval(pings)
      socket.close()
      reject(new Error('Mattermost closed the connection'))
      if (isLost) {
        on.lost()
      }
    }
    // A sleeping computer or a dead network closes nothing by itself.
    const pings = setInterval(() => {
      if (!alive) {
        return end(true)
      }
      alive = false
      socket.send(JSON.stringify({ seq: (seq += 1), action: 'ping' }))
    }, 20_000)
    signal.addEventListener('abort', () => end(false), { once: true })
    socket.addEventListener('close', () => end(true))
    socket.addEventListener('error', () => end(true))
    socket.addEventListener('open', () => {
      const data = { token: this.token }
      socket.send(JSON.stringify({ seq, action: 'authentication_challenge', data }))
    })
    socket.addEventListener('message', ({ data }) => {
      alive = true
      const message = JSON.parse(String(data))
      if (message.event === 'hello') {
        resolve({ close: () => end(false) })
      } else if (message.status === 'FAIL') {
        // Also the only sign of a token that was revoked: the line stays open and silent.
        end(true)
      } else if (message.event === 'posted') {
        on.posted(JSON.parse(message.data.post))
      }
    })
    return opened
  }
}
