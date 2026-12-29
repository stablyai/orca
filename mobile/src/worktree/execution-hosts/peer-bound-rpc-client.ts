import type { RpcClient } from '../../transport/rpc/rpc-client-contract'

const views = new WeakMap<RpcClient, { peer: string; client: RpcClient }>()

export function peerBoundRpcClient(client: RpcClient, expectedPeerFingerprint: string): RpcClient {
  const existing = views.get(client)
  if (existing?.peer === expectedPeerFingerprint) {
    return existing.client
  }
  const bound: RpcClient = {
    ...client,
    requestRoute: () => ({
      client: bound,
      intermediary: client.requestRoute?.(undefined).intermediary
    }),
    sendRequest: (method, params, options) =>
      client.sendRequest(method, params, {
        ...options,
        envelope: { ...options?.envelope, expectedPeerFingerprint }
      }),
    subscribe: (method, params, listener, options) =>
      client.subscribe(method, params, listener, {
        ...options,
        envelope: { ...options?.envelope, expectedPeerFingerprint }
      })
  }
  views.set(client, { peer: expectedPeerFingerprint, client: bound })
  return bound
}
