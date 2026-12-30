/** The few parts of Slack's answers that the plugin reads. */
export type User = {
  id: string
  name: string
  is_bot?: boolean
  profile?: { display_name?: string; real_name?: string }
}
export type Channel = { id: string; name?: string; is_im?: boolean }
export type Message = {
  ts: string
  channel: string
  thread_ts?: string
  user?: string
  bot_id?: string
  subtype?: string
  text?: string
  attachments?: { is_share?: boolean; author_id?: string; author_name?: string; text?: string }[]
}
export type Block = { type: string; [field: string]: unknown }
export type Pressed = {
  type: string
  user: { id: string }
  container: { channel_id: string; message_ts: string; thread_ts?: string }
  message?: { text?: string; blocks?: Block[] }
  actions: { action_id: string; action_ts: string }[]
}
type Envelope = {
  type: string
  reason?: string
  envelope_id?: string
  payload?: Pressed & { event?: Message & { type: string } }
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
    readonly retryAfterMs?: number
  ) {
    super(`Slack says: ${code.replaceAll('_', ' ')}`)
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

/** Slack closes a line every few hours, and one that died makes no sound. */
const RENEW_MS = 10 * 60_000

type Hears = {
  /** Slack takes the message as delivered once this resolves, and sends it again if it fails. */
  message: (message: Message) => Promise<unknown>
  /** If this fails or takes 3 seconds, Slack itself shows the person that the press failed. */
  pressed: (press: Pressed) => Promise<unknown>
  lost: (reason?: string) => void
}

export class SlackApi {
  constructor(private readonly token: string) {}

  async call<T>(
    method: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal
  ): Promise<T> {
    // Not every method that reads takes JSON.
    const body = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined) {
        body.set(key, typeof value === 'object' ? JSON.stringify(value) : String(value))
      }
    }
    const response = await fetch(`https://slack.com/api/${method}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.token}` },
      body,
      signal
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each caller names what this method of Slack's API returns.
    const answer = (await response.json().catch(() => null)) as
      | (T & { ok: boolean; error?: string })
      | null
    if (!answer?.ok) {
      const seconds = Number(response.headers.get('Retry-After'))
      throw new ApiError(
        answer?.error ?? `http ${response.status}`,
        response.status,
        seconds > 0 ? seconds * 1000 : undefined
      )
    }
    return answer
  }

  /** For the app token. Resolves once Slack says hello. */
  async listen(hears: Hears, signal: AbortSignal): Promise<{ close(): void }> {
    let isOver = false
    let current = await this.open(hears, signal, () => void renew())
    const lost = (reason?: string): void => {
      if (!isOver) {
        close()
        hears.lost(reason)
      }
    }
    const renew = async (): Promise<void> => {
      try {
        // The new line first, so that nothing falls between them.
        const next = await this.open(hears, signal, () => void renew())
        current.onclose = null
        current.close()
        current = next
        current.onclose = () => lost()
        if (isOver) {
          current.close()
        }
      } catch (error) {
        lost(error instanceof ApiError ? error.code : undefined)
      }
    }
    const timer = setInterval(() => void renew(), RENEW_MS)
    const close = (): void => {
      isOver = true
      clearInterval(timer)
      current.close()
    }
    current.onclose = () => lost()
    return { close }
  }

  private async open(hears: Hears, signal: AbortSignal, renew: () => void): Promise<WebSocket> {
    const { url } = await this.call<{ url: string }>('apps.connections.open', {}, signal)
    const socket = new WebSocket(url)
    return new Promise((resolve, reject) => {
      const fail = (): void => reject(new Error('Slack closed the connection.'))
      socket.addEventListener('close', fail)
      socket.addEventListener('error', fail)
      signal.addEventListener('abort', () => socket.close(), { once: true })
      socket.addEventListener('message', ({ data }) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: everything on this line is an envelope.
        const { type, envelope_id: id, payload } = JSON.parse(String(data)) as Envelope
        if (type === 'hello') {
          resolve(socket)
        } else if (type === 'disconnect') {
          renew()
        } else if (id && payload) {
          const done =
            payload.type === 'block_actions'
              ? hears.pressed(payload)
              : payload.event?.type === 'message'
                ? hears.message(payload.event)
                : Promise.resolve()
          done.then(() => socket.send(JSON.stringify({ envelope_id: id }))).catch(() => {})
        }
      })
    })
  }
}
