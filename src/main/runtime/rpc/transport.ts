// Transports own connection lifecycle; RPC binds messages across Unix sockets, WebSockets and named pipes.
// Rich message context (abort signals, authenticated sockets) requires each concrete transport type.
import type { RpcBinarySender } from './transports/rpc-binary-sender'

// Unix per-request hooks: connection close aborts long polls; only opted-in long polls pay for keepalive timers (design §3.1).
export type RpcMessageContext = {
  signal: AbortSignal
  startKeepalive: () => void
  /** Stable per-connection identity so streaming handlers can key state without colliding across sockets. */
  connectionId?: string
  /** Streaming dispatch: binary frames ride this connection as base64 NDJSON lines; absent on unary-only transports. */
  sendBinary?: RpcBinarySender
  /** Set by the admission layer when a dispatch takes the streaming path. The transport then keeps
   *  the dispatch open past the handler's return: a subscribe handler registers its callbacks and
   *  returns, so its return is not the stream's end (the socket close ends it, as on WebSockets). */
  streaming?: boolean
}

export type RpcTransport = {
  start(): Promise<void>
  stop(): Promise<void>
}
