import type { TicketEvent } from '../contracts'

export type { EngineBuild } from '../contracts'

/** Wire protocol shared with clients; no server imports here. Bump on any incompatible change. */
export const PROTOCOL_VERSION = 1
export const PROTOCOL_HEADER = 'x-quibo-protocol'

/** POST {method: '<group>.<method>', args} -> {result} | {error: {code, message}} */
/** For agents: a session's own token, one fixed operation. No version, the caller is ours. */
export const BROKER_PATH = '/broker'
export const RPC_PATH = '/rpc'
/** GET -> {protocol, schemaVersion, actor, engine?: EngineBuild} */
export const CONNECT_PATH = '/connect'
/** WebSocket; `?since=<sequence>` resumes, without it only new events arrive. */
export const EVENTS_PATH = '/events'

/** The token stopped working or its rights changed: reconnect to find out which. */
export const CLOSE_UNAUTHORIZED = 4401

export type StreamMessage =
  | { type: 'ready'; sequence: number }
  | { type: 'event'; event: TicketEvent }
