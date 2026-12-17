import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type {
  SendRequestOptions,
  UnvalidatedRpcRequestPort
} from '../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../transport/rpc/rpc-wire-types'
import { isHostReadClient, readViewBase } from './host-read-client'
import { trackHostRequest } from './host-request-stall'
import { hostConnectionEpoch } from './host-status-query'

const HOST_SETTINGS_CACHE_TTL_MS = 5_000
export type HostSettingsClient = UnvalidatedRpcRequestPort &
  Partial<Pick<RpcClient, 'getState' | 'getGeneration' | 'getLastConnectedAt'>>

type Flight = { promise: Promise<RpcResponse>; version: number }
type Entry = {
  epoch: string
  version: number
  landed?: { reply: RpcResponse; at: number }
  pendingFailFast?: Flight
  pendingQueued?: Flight
}

const probe = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'settings.host-shared-get',
    method: 'settings.get',
    acceptance: 'success-result-or-skip',
    barrier: 'after-caller-barrier',
    read: (value) => ({
      compatible: true,
      variant: 'raw',
      value,
      salvage: { droppedPaths: [], droppedCount: 0 }
    })
  })
)
const cache = new WeakMap<object, Entry>()
let invalidationEpoch = 0
const connectedEpoch = (c: HostSettingsClient) =>
  c.getState?.() === 'connected' && typeof c.getLastConnectedAt?.() === 'number'
    ? hostConnectionEpoch(c)
    : null

export function invalidateHostSettingsCache(client: HostSettingsClient | null | undefined): void {
  if (!client) {
    return
  }
  // Bump the shared invalidation epoch so execution-host scoped wrappers derived from `client` also miss stale landed replies.
  invalidationEpoch += 1
  const entry = cache.get(readViewBase(client))
  if (entry) {
    entry.landed = undefined
    entry.version += 1
  }
}

const sendRaw = (client: HostSettingsClient, options?: SendRequestOptions) =>
  trackHostRequest(
    client,
    options ? probe.request(client, undefined, options) : probe.request(client)
  )

function readSettings(
  client: HostSettingsClient,
  reuseLanded: boolean,
  options?: SendRequestOptions
): Promise<RpcResponse> {
  const conn = readViewBase(client)
  if (conn.getState && conn.getState() !== 'connected') {
    return sendRaw(client, options)
  }
  const liveEpoch = connectedEpoch(conn)
  const epoch = liveEpoch ? `${liveEpoch}:${invalidationEpoch}` : `unscoped:${invalidationEpoch}`
  let entry = cache.get(conn)
  if (!entry || entry.epoch !== epoch) {
    cache.set(conn, (entry = { epoch, version: 0 }))
  }
  const hasCustomOptions =
    options !== undefined &&
    Object.entries(options).some(([k, v]) => k !== 'failWhenDisconnected' && v !== undefined)
  const { landed, version } = entry
  if (
    !hasCustomOptions &&
    reuseLanded &&
    liveEpoch &&
    landed &&
    Date.now() - landed.at < HOST_SETTINGS_CACHE_TTL_MS
  ) {
    return Promise.resolve(landed.reply)
  }
  const slot: 'pendingFailFast' | 'pendingQueued' =
    isHostReadClient(client) || options?.failWhenDisconnected === true
      ? 'pendingFailFast'
      : 'pendingQueued'
  if (!hasCustomOptions && entry[slot]?.version === version) {
    return entry[slot].promise
  }
  // A queued reader takes a fail-fast read's answer; a failure on a live connection sends its own, a drop rejects as its own would.
  const failFast = entry.pendingFailFast
  if (!hasCustomOptions && slot === 'pendingQueued' && failFast?.version === version) {
    const live = () => !conn.getState || conn.getState() === 'connected'
    const own = () => readSettings(client, reuseLanded, options)
    return failFast.promise.then(
      (reply) => (reply.ok || !live() ? reply : own()),
      (error: unknown) => {
        if (live()) {
          return own()
        }
        throw error
      }
    )
  }
  const promise = sendRaw(client, options).then((reply) => {
    const currentEpoch = connectedEpoch(conn)
    if (
      !hasCustomOptions &&
      reply.ok &&
      currentEpoch &&
      `${currentEpoch}:${invalidationEpoch}` === entry.epoch &&
      entry.version === version
    ) {
      entry.landed = { reply, at: Date.now() }
    }
    return reply
  })
  if (!hasCustomOptions) {
    const flight: Flight = (entry[slot] = { promise, version })
    const clear = () => {
      if (entry[slot] === flight) {
        entry[slot] = undefined
      }
    }
    void promise.then(clear, clear)
  }
  return promise
}

export const readHostSettingsReply = (client: HostSettingsClient, options?: SendRequestOptions) =>
  readSettings(client, true, options)

export function connectionHostSettingsRead<
  Op extends { operation: { method: 'settings.get' }; interpret: (reply: RpcResponse) => unknown }
>(
  read: Op,
  reuse: 'cached' | 'in-flight' = 'cached'
): {
  readonly operation: Op['operation']
  readonly interpret: Op['interpret']
  readonly request: (
    client: HostSettingsClient,
    params?: undefined,
    options?: SendRequestOptions
  ) => Promise<RpcResponse>
} {
  return Object.freeze({
    operation: read.operation,
    interpret: read.interpret,
    request: (client: HostSettingsClient, _params?: undefined, options?: SendRequestOptions) =>
      readSettings(client, reuse === 'cached', options)
  })
}
