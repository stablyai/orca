import { AsyncLocalStorage } from 'node:async_hooks'
import type { McpServerConnection } from '#shared/mcp-servers/mcp-servers'
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError
} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'

export type Connect = () => Promise<McpServerConnection>
export type HttpConnection = Extract<McpServerConnection, { url: string }>
type SendOptions = NonNullable<Parameters<StreamableHTTPClientTransport['send']>[1]> & {
  onUnresumableResponseEnd?: () => void
}
export type UpstreamTransport = Pick<
  StreamableHTTPClientTransport,
  | 'onmessage'
  | 'onerror'
  | 'onclose'
  | 'start'
  | 'terminateSession'
  | 'close'
  | 'setProtocolVersion'
> &
  Partial<Pick<StreamableHTTPClientTransport, 'sessionId'>> & {
    send(message: JSONRPCMessage, options?: SendOptions): Promise<void>
  }

const responseEnd = new AsyncLocalStorage<() => void>()

async function observePostResponse(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit
): Promise<Response> {
  const ended = responseEnd.getStore()
  const response = await fetch(input, init)
  const mediaType = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()
  if (
    !ended ||
    init?.method !== 'POST' ||
    !response.ok ||
    response.status === 202 ||
    mediaType !== 'text/event-stream'
  ) {
    return response
  }
  // The SDK parses the tail of the stream asynchronously. Give its reply and resume callbacks
  // the rest of this turn before deciding whether the request was left unanswered.
  const notify = () => setImmediate(ended)
  if (!response.body) {
    notify()
    return response
  }
  const reader = response.body.getReader()
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const chunk = await reader.read()
          if (!chunk.done) {
            controller.enqueue(chunk.value)
            return
          }
          controller.close()
        } catch (error) {
          controller.error(error)
        }
        reader.releaseLock()
        notify()
      },
      async cancel(reason: unknown) {
        try {
          await reader.cancel(reason)
        } finally {
          reader.releaseLock()
        }
      }
    },
    { highWaterMark: 0 }
  )
  return new Response(body, response)
}

class BridgeHttpTransport extends StreamableHTTPClientTransport {
  override send(message: JSONRPCMessage | JSONRPCMessage[], options?: SendOptions): Promise<void> {
    const ended = options?.onUnresumableResponseEnd
    if (!ended) {
      return super.send(message, options)
    }
    let resumable = false
    // Each SDK send has its own POST; GET reconnects and sibling sends cannot settle this request.
    return responseEnd.run(
      () => {
        if (!resumable) {
          ended()
        }
      },
      () =>
        super.send(message, {
          ...options,
          onresumptiontoken: (token) => {
            resumable = true
            options?.onresumptiontoken?.(token)
          }
        })
    )
  }
}

export const createHttpTransport = (connection: HttpConnection): UpstreamTransport =>
  new BridgeHttpTransport(new URL(connection.url), {
    requestInit: { headers: connection.headers },
    fetch: observePostResponse
  })

/** A replayed handshake that gets no answer fails the message instead of holding every later one. */
export const HANDSHAKE_TIMEOUT_MS = 30_000
/** Bound best-effort DELETE session teardown so SIGTERM/SIGINT/EOF never hangs on a stalled server. */
export const TERMINATE_SESSION_TIMEOUT_MS = 2_000
export const RECONNECT_ID = 'orca-reconnect-'

/**
 * Rejects once `ms` have passed, until cancelled. Its rejection is already handled, so losing a
 * race to it never leaves an unhandled rejection behind.
 */
export function deadline(ms: number, message: string): { expired: Promise<never>; cancel(): void } {
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  void expired.catch(() => {})
  return { expired, cancel: () => clearTimeout(timer) }
}

export async function terminateSessionWithTimeout(
  terminate: () => Promise<void>,
  timeoutMs: number
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.resolve()
        .then(terminate)
        .catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
        timer.unref?.()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

export const waitForShutdown = (): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      process.stdin.off('end', done)
      process.stdin.off('close', done)
      process.off('SIGINT', done)
      process.off('SIGTERM', done)
      resolve()
    }
    process.stdin.once('end', done)
    process.stdin.once('close', done)
    process.once('SIGINT', done)
    process.once('SIGTERM', done)
  })

/**
 * The server never ran the message: nothing listened (Orca restarted, so its relay moved), or it
 * refused the token or session before running anything.
 */
export function neverReachedServer(error: unknown): boolean {
  if (error instanceof StreamableHTTPError) {
    return error.code === 401 || error.code === 403 || error.code === 404
  }
  return error instanceof Error && errnoCodeOrUnknown(error.cause) === 'ECONNREFUSED'
}

export const isRequest = (
  message: JSONRPCMessage
): message is JSONRPCMessage & { id: string | number; method: string } =>
  'method' in message && 'id' in message
export const isInitialize = (message: JSONRPCMessage): boolean =>
  isRequest(message) && message.method === 'initialize'
export const isInitialized = (message: JSONRPCMessage): boolean =>
  'method' in message && !('id' in message) && message.method === 'notifications/initialized'
export const cancelledRequestId = (message: JSONRPCMessage): string | number | null => {
  if (!('method' in message) || 'id' in message || message.method !== 'notifications/cancelled') {
    return null
  }
  const id = message.params?.requestId
  return typeof id === 'string' || typeof id === 'number' ? id : null
}
