import { hashKey, type Query, type QueryClient } from '@tanstack/react-query'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { askableRead } from './askable-reads'
import { holdsRestoredHostQueryData } from './host-query-persistence'
import { registerHostReadView, trackHostRequest } from './host-request-stall'

type Dispatch = <T>(send: () => Promise<T>) => Promise<T>

const readViews = new WeakMap<RpcClient, RpcClient>()
const writeViews = new WeakMap<RpcClient, RpcClient>()
const viewBases = new WeakMap<object, RpcClient>()

/** Returns a TanStack query entry plus whether its data is live (non-persisted, non-invalidated) and fresher than `maxAgeMs`. */
export function findFreshHostQuery<T>(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  maxAgeMs = 60_000
): { entry: Query<T> | undefined; freshData: T | undefined } {
  const entry = queryClient.getQueryCache().find<T>({ queryKey, exact: true })
  const freshData =
    entry &&
    !entry.state.isInvalidated &&
    !holdsRestoredHostQueryData(queryClient, hashKey(queryKey)) &&
    Date.now() - entry.state.dataUpdatedAt < maxAgeMs
      ? entry.state.data
      : undefined
  return { entry, freshData }
}

/** The client a read view was made from, or the client itself; per-connection state keys on this. */
export function readViewBase<T extends object>(client: T): T | RpcClient {
  return viewBases.get(client) ?? client
}

/** Whether `client` is a fail-fast view rather than a queueing base client. */
export function isHostReadClient(client: object): boolean {
  return viewBases.has(client)
}

// Query reads reject at once while the host is down instead of queueing for the reconnect; the connected edge refetches them.
// Memoized per client: loaders key delta baselines and in-flight joins on the client object.
export function hostReadClient(client: RpcClient): RpcClient {
  return failFastView(client, readViews, askableRead)
}

/** Fails fast like a read, but goes once: Retry on a slow wait never sends a write again. */
export function hostWriteClient(client: RpcClient): RpcClient {
  return failFastView(client, writeViews, (send) => send())
}

function failFastView(
  client: RpcClient,
  views: WeakMap<RpcClient, RpcClient>,
  dispatch: Dispatch
): RpcClient {
  const existing = views.get(client)
  if (existing) {
    return existing
  }
  const requestRoute = client.requestRoute
  // Built like routeRpcClientCalls: delegate every member, and never own the shared connection.
  const view: RpcClient = {
    requestRoute:
      requestRoute &&
      ((params) => {
        const route = requestRoute.call(client, params)
        return { ...route, client: failFastView(route.client, views, dispatch) }
      }),
    sendRequest: (method, params, options) =>
      trackHostRequest(
        client,
        dispatch(() =>
          client.sendRequest(method, params, { ...options, failWhenDisconnected: true })
        )
      ),
    subscribe: (method, params, onData, options) =>
      client.subscribe(method, params, onData, options),
    updateTerminalSubscriptionViewport: (terminal, viewport) =>
      client.updateTerminalSubscriptionViewport(terminal, viewport),
    getState: () => client.getState(),
    getReconnectAttempt: () => client.getReconnectAttempt(),
    getLastConnectedAt: () => client.getLastConnectedAt(),
    getLastInboundAt: client.getLastInboundAt && (() => client.getLastInboundAt?.() ?? null),
    getLastBulkPartAt: client.getLastBulkPartAt && (() => client.getLastBulkPartAt?.() ?? null),
    getGeneration: client.getGeneration && (() => client.getGeneration?.() ?? 0),
    getHostScope: client.getHostScope && (() => client.getHostScope?.()),
    carriesRpcEnvelope: client.carriesRpcEnvelope && (() => client.carriesRpcEnvelope?.() ?? true),
    onStateChange: (listener) => client.onStateChange(listener),
    notifyForeground: (reason) => client.notifyForeground(reason),
    probeLivenessNow: client.probeLivenessNow && (() => client.probeLivenessNow?.()),
    close: () => {}
  }
  views.set(client, view)
  viewBases.set(view, client)
  registerHostReadView(view, client)
  return view
}
