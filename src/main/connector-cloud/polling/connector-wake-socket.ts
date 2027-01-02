// One wake socket: it only says "poll now". Keepalives go out every interval; the cloud answers them.
import WebSocket, { type RawData } from 'ws'
import {
  CONNECTOR_WAKE_CLOSE_CODE,
  CONNECTOR_SHARES_CHANGED_FRAME,
  CONNECTOR_WAKE_FRAME,
  CONNECTOR_WAKE_GAP_HEADER,
  CONNECTOR_WAKE_KEEPALIVE_FRAME,
  CONNECTOR_WAKE_KEEPALIVE_INTERVAL_MS,
  CONNECTOR_WAKE_MAX_INBOUND_FRAME_BYTES,
  connectorWakeCloseAction,
  type ConnectorWakeCloseAction
} from '../../../../cloud/packages/connector-contract/src/wake-messages'
import { createEnvProxiedWebSocket } from '#shared/network/websocket/env-proxy-websocket-agent'
import { parseRetryAfterHeaderMs } from '#shared/network/retry-after-header'
import { createRoutedWebSocketAgentSelector } from '../../network/websocket-proxy-route'

const MAX_RETRY_AFTER_MS = 5 * 60_000
const HANDSHAKE_TIMEOUT_MS = 15_000
const KEEPALIVE_ACK_TIMEOUT_MS = 10_000
// An ack deadline this late ran after the process was held back (App Nap, sleep, a busy main thread).
const STALLED_DEADLINE_MS = KEEPALIVE_ACK_TIMEOUT_MS + 1_000

/** How a socket ended: before it opened (`opened` false) or after. */
export type ConnectorWakeSocketEnd = {
  opened: boolean
  action: ConnectorWakeCloseAction
  /** A 503's Retry-After, before the upgrade, 5 minutes at most. */
  retryAfterMs: number | null
  code: number | null
}

export type ConnectorWakeSocketLike = Pick<
  WebSocket,
  'send' | 'close' | 'terminate' | 'readyState'
> & {
  on(event: 'open', listener: () => void): unknown
  on(event: 'message', listener: (data: RawData) => void): unknown
  on(event: 'close', listener: (code: number) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  on(
    event: 'unexpected-response',
    listener: (
      request: unknown,
      response: { statusCode?: number; headers: { 'retry-after'?: string } }
    ) => void
  ): unknown
}

export type ConnectorWakeSocketFactory = (
  url: string,
  headers: Record<string, string>
) => ConnectorWakeSocketLike

const wakeSocketAgentFor = createRoutedWebSocketAgentSelector()

const createConnectorWakeSocket: ConnectorWakeSocketFactory = (url, headers) =>
  createEnvProxiedWebSocket(url, {
    agent: wakeSocketAgentFor(url),
    headers,
    perMessageDeflate: false,
    handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    maxPayload: CONNECTOR_WAKE_MAX_INBOUND_FRAME_BYTES
  })

type ConnectorWakeSocketHandlers = {
  opened(): void
  wake(): void
  /** The account's shares changed: read the share list. */
  sharesChanged(): void
  /** Called once. */
  ended(end: ConnectorWakeSocketEnd): void
}

/** Opens one socket; `close()` ends it without calling `ended`. */
export function openConnectorWakeSocket(
  url: string,
  token: string,
  gapMs: number | null,
  handlers: ConnectorWakeSocketHandlers,
  factory: ConnectorWakeSocketFactory = createConnectorWakeSocket,
  random: () => number = Math.random
): { close(): void } {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` }
  if (gapMs !== null) {
    headers[CONNECTOR_WAKE_GAP_HEADER] = String(Math.max(0, Math.round(gapMs)))
  }
  const socket = factory(url, headers)
  let opened = false
  let done = false
  let preUpgrade: { status: number; retryAfterMs: number | null } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let awaitingAck = false

  const finish = (end: ConnectorWakeSocketEnd | null): void => {
    if (done) {
      return
    }
    done = true
    clearTimeout(timer ?? undefined)
    if (end) {
      handlers.ended(end)
    }
  }
  const schedule = (delayMs: number, next: () => void): void => {
    clearTimeout(timer ?? undefined)
    timer = setTimeout(next, delayMs)
    timer.unref?.()
  }
  const keepAlive = (heldBack = false): void => {
    const sentAt = Date.now()
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(CONNECTOR_WAKE_KEEPALIVE_FRAME)
    }
    awaitingAck = true
    schedule(KEEPALIVE_ACK_TIMEOUT_MS, () => {
      // The App Nap guard (#40010): the ack may be waiting unread, so ask once more.
      if (!heldBack && Date.now() - sentAt > STALLED_DEADLINE_MS) {
        keepAlive(true)
        return
      }
      console.warn('[connector] wake connection stopped answering; reconnecting')
      socket.terminate()
      finish({ opened, action: 'backoff', retryAfterMs: null, code: null })
    })
  }

  socket.on('open', () => {
    if (done) {
      return
    }
    opened = true
    // Hosts that connected together must not all find a stalled service dead together.
    schedule(random() * CONNECTOR_WAKE_KEEPALIVE_INTERVAL_MS, keepAlive)
    handlers.opened()
  })
  socket.on('message', (data) => {
    if (awaitingAck && !done) {
      awaitingAck = false
      schedule(CONNECTOR_WAKE_KEEPALIVE_INTERVAL_MS, keepAlive)
    }
    const frame = data.toString()
    if (frame === CONNECTOR_WAKE_FRAME && !done) {
      handlers.wake()
    } else if (frame === CONNECTOR_SHARES_CHANGED_FRAME && !done) {
      handlers.sharesChanged()
    }
    // Anything else (the keepalive ack, a newer cloud's frame) only proves the link.
  })
  socket.on('unexpected-response', (_request, response) => {
    const status = response.statusCode ?? 0
    preUpgrade = {
      status,
      retryAfterMs: parseRetryAfterHeaderMs(response.headers['retry-after'], MAX_RETRY_AFTER_MS)
    }
    socket.terminate()
  })
  socket.on('error', () => {
    // 'close' follows and reports the end.
  })
  socket.on('close', (code) => {
    if (preUpgrade) {
      const { status } = preUpgrade
      const action = status === 401 ? 'refresh-token' : 'backoff'
      finish({ opened: false, action, retryAfterMs: preUpgrade.retryAfterMs, code: status })
      return
    }
    if (code === CONNECTOR_WAKE_CLOSE_CODE.FRAME_TOO_BIG) {
      console.error('[connector] wake socket closed: frame too big')
    }
    finish({ opened, action: connectorWakeCloseAction(code), retryAfterMs: null, code })
  })

  return {
    close: () => {
      finish(null)
      socket.close()
    }
  }
}
