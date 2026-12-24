// Transports own connection lifecycle; RPC binds messages across Unix sockets, WebSockets and named pipes.
// Rich message context (abort signals, authenticated sockets) requires each concrete transport type.

import type { RpcBinarySender } from './transports/rpc-binary-sender'

// Unix per-request hooks: connection close aborts long polls; only opted-in long polls pay for keepalive timers (design §3.1).
export type RpcMessageContext = {
  signal: AbortSignal
  startKeepalive: () => void
  /** Stable id for this local socket connection, used to scope streaming subscriptions. */
  connectionId?: string
  /** Sends a binary frame over the local socket as an NDJSON base64 envelope. */
  sendBinary?: RpcBinarySender
}

export type RpcTransport = {
  start(): Promise<void>
  stop(): Promise<void>
}
