import { useEffect } from 'react'
import { useQueryClient, type Query, type QueryClient } from '@tanstack/react-query'
import { createHostConnectRefetchGate } from '../transport/hosts/host-connect-refetch-gate'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { hostScopeKey } from './host-query-key'

type Watch = { holders: number; stop: () => void }

const watches = new WeakMap<QueryClient, Map<RpcClient, Watch>>()

// A live stream rewrites its own cache entry after the registry replays it.
function refetchesOnConnect(query: Query): boolean {
  return query.meta?.streamBacked !== true
}

// One connected-edge listener per world per host client, however many screens read that host.
export function retainHostConnectionInvalidation(
  queryClient: QueryClient,
  hostId: string,
  client: RpcClient
): () => void {
  let byClient = watches.get(queryClient)
  if (!byClient) {
    byClient = new Map()
    watches.set(queryClient, byClient)
  }
  let watch = byClient.get(client)
  if (!watch) {
    const gate = createHostConnectRefetchGate()
    gate.observe(client.getState())
    const stop = client.onStateChange((state) => {
      if (gate.observe(state)) {
        const queryKey = hostScopeKey(hostId)
        void queryClient.invalidateQueries(
          { queryKey, predicate: (query) => refetchesOnConnect(query) && !query.meta?.abortable },
          { cancelRefetch: false }
        )
        for (const query of queryClient.getQueryCache().findAll({ queryKey })) {
          if (refetchesOnConnect(query) && query.meta?.abortable === true) {
            const match = { queryKey: query.queryKey, exact: true }
            void queryClient.cancelQueries(match).then(() => {
              return queryClient.refetchQueries({ ...match, type: 'active' })
            })
          }
        }
      }
    })
    watch = { holders: 0, stop }
    byClient.set(client, watch)
  }
  const held = watch
  held.holders += 1
  return () => {
    held.holders -= 1
    if (held.holders === 0) {
      held.stop()
      byClient.delete(client)
    }
  }
}

export function useHostConnectionInvalidation(hostId: string, client: RpcClient | null): void {
  const queryClient = useQueryClient()
  useEffect(
    () => (client ? retainHostConnectionInvalidation(queryClient, hostId, client) : undefined),
    [queryClient, hostId, client]
  )
}
