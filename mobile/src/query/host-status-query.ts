import {
  hostStatusProbe,
  readProbedHostStatus
} from '../transport/connection/host-status-probe-operations'
import type { HostStatusReply } from '../transport/hosts/host-status-reply-schema'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type {
  SendRequestOptions,
  UnvalidatedRpcRequestPort
} from '../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'

import { readViewBase } from './host-read-client'

export type HostStatusClient = UnvalidatedRpcRequestPort &
  Partial<Pick<RpcClient, 'getState' | 'getGeneration' | 'getLastConnectedAt' | 'requestRoute'>>

// `readAt` (monotonic) is absent on a status the shell seeded: only an answer this world read stands in for a connect-time read.
type LandedStatus = { reply: RpcResponse; status: HostStatusReply; readAt?: number }
type ConnectionStatus = { epoch: string; landed?: LandedStatus; pending?: Promise<RpcResponse> }

// A connect starts several readers (descriptor, gates, the page) a beat apart; later mounts and taps read anew.
const CONNECT_BURST_MS = 1_000

// Keyed by client, so each JS world (native heap, each page document) holds its own.
const statuses = new WeakMap<object, ConnectionStatus>()

export const hostConnectionEpoch = (
  client: Pick<HostStatusClient, 'getGeneration' | 'getLastConnectedAt'>
) => `${client.getGeneration?.()}:${client.getLastConnectedAt?.()}`

// Why: a routed view answers status.get from a server behind the desktop, which can restart or reconnect while
// this connection stays up, and a client with no connect time has no epoch to hold an answer to.
export function directConnectionEpoch(client: HostStatusClient): string | null {
  return client.requestRoute === undefined && typeof client.getLastConnectedAt?.() === 'number'
    ? hostConnectionEpoch(client)
    : null
}

const decodedReplies = new WeakMap<RpcResponse, ReturnType<typeof readProbedHostStatus>>()

/** Decodes a status.get reply once; decoding reports salvaged fields, and joined readers share one reply. */
export function decodeHostStatusReply(reply: RpcResponse): ReturnType<typeof readProbedHostStatus> {
  if (decodedReplies.has(reply)) {
    return decodedReplies.get(reply) ?? null
  }
  const decoded = readProbedHostStatus(reply)
  decodedReplies.set(reply, decoded)
  return decoded
}

// Keep each caller's own call shape: recordings pin the arguments a read was sent with.
function sendStatusGet(client: HostStatusClient, options: SendRequestOptions | undefined) {
  return options
    ? hostStatusProbe.request(client, undefined, options)
    : hostStatusProbe.request(client)
}

// The live direct connection that answers this client's status.get, or null when none may hold an answer.
// status.get carries no params, so a view that routes by params sends it where its base client would.
function statusConnection(
  view: HostStatusClient
): { connection: HostStatusClient; epoch: string } | null {
  // A query's read view shares its connection's status; it still sends through the view.
  const client = readViewBase(view)
  const route = client.requestRoute?.(undefined)
  if (route) {
    return route.intermediary || route.client === client ? null : statusConnection(route.client)
  }
  const epoch = client.getState?.() === 'connected' ? directConnectionEpoch(client) : null
  return epoch === null ? null : { connection: client, epoch }
}

/** The status this connection already received; undefined when it has none or may not reuse one. */
export function connectionHostStatus(client: HostStatusClient): LandedStatus | undefined {
  const live = statusConnection(client)
  if (!live) {
    return undefined
  }
  const entry = statuses.get(live.connection)
  return entry?.epoch === live.epoch ? entry.landed : undefined
}

/** Seeds this connection's landed status from a complete fresh shell init so sync readers and readHostStatusReply reuse it. */
export function seedConnectionHostStatus(client: HostStatusClient, status: HostStatusReply): void {
  const live = statusConnection(client)
  if (!live) {
    return
  }
  const { connection, epoch } = live
  let entry = statuses.get(connection)
  if (entry?.epoch !== epoch) {
    entry = { epoch }
    statuses.set(connection, entry)
  }
  if (entry.landed) {
    return
  }
  const runtimeId = typeof status.runtimeId === 'string' ? status.runtimeId : undefined
  const reply: RpcResponse = {
    id: 'shell-host-status',
    ok: true,
    result: status,
    ...(runtimeId ? { _meta: { runtimeId } } : {})
  }
  entry.landed = { reply, status }
}

/** Sends status.get, joining one already out on this connection or read as it connected; a readable answer becomes the connection's status. */
export function sendHostStatusRead(
  client: HostStatusClient,
  options?: SendRequestOptions
): Promise<RpcResponse> {
  const live = statusConnection(client)
  if (!live) {
    return sendStatusGet(client, options)
  }
  const { connection, epoch } = live
  let entry = statuses.get(connection)
  if (entry?.epoch !== epoch) {
    entry = { epoch }
    statuses.set(connection, entry)
  }
  if (entry.pending) {
    return entry.pending
  }
  const connectedFor = Date.now() - (connection.getLastConnectedAt?.() ?? Infinity)
  const readFor = performance.now() - (entry.landed?.readAt ?? -Infinity)
  // The answer's own age is monotonic, so a wall clock stepped back cannot make an old one stand.
  if (entry.landed && Math.max(connectedFor, readFor) < CONNECT_BURST_MS && connectedFor >= 0) {
    return Promise.resolve(entry.landed.reply)
  }
  const owner = entry
  // Other readers join this send, so one reader's abort or fence must not fail theirs; it is a read, so sending is safe.
  const { signal: _signal, beforeSend: _beforeSend, ...shared } = options ?? {}
  const pending = sendStatusGet(client, options && shared).then((reply) => {
    const status = decodeHostStatusReply(reply)?.status
    const now = statusConnection(client)
    if (status && now?.connection === connection && now.epoch === epoch) {
      owner.landed = { reply, status, readAt: performance.now() }
    }
    return reply
  })
  owner.pending = pending
  const settle = () => {
    if (owner.pending === pending) {
      owner.pending = undefined
    }
  }
  void pending.then(settle, settle)
  return pending
}

/**
 * The connection's status, read at most once per connection. Only for fields fixed for the desktop process's life
 * (protocol window, non-browser capabilities, platform, runtime id); a restart is a new connection. Live fields
 * (screencast capability, floating workspace flag, Windows shell) need a fresh read: the host gate reads on every mount.
 */
export function readHostStatusReply(
  client: HostStatusClient,
  options?: SendRequestOptions
): Promise<RpcResponse> {
  const landed = connectionHostStatus(client)
  return landed ? Promise.resolve(landed.reply) : sendHostStatusRead(client, options)
}

/**
 * A status.get operation whose requests take the connection's status instead of sending their own.
 * `live` readers need a field the desktop can change while connected, so they only join a read already out or the connect's own.
 */
export function connectionHostStatusRead<Verdict>(
  read: { operation: { method: 'status.get' }; interpret: (reply: RpcResponse) => Verdict },
  reuse: 'landed' | 'live' = 'landed'
) {
  const send = reuse === 'live' ? sendHostStatusRead : readHostStatusReply
  return Object.freeze({
    interpret: read.interpret,
    request: (client: HostStatusClient, _params?: undefined, options?: SendRequestOptions) =>
      send(client, options)
  })
}
