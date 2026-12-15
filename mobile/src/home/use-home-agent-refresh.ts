import { useCallback } from 'react'
import { notifyManager, type QueryClient } from '@tanstack/react-query'
import { homeWorktreeCountsKey } from '../host-screen/catalog/host-list-queries'
import { hostScopeKey } from '../query/host-query-key'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'
import { homeRelayedServersQuery } from './use-home-relayed-servers'

type HomeAllClientsEntry = { hostId: string; client: RpcClient }

// A write's read is fresh, not one already out: that one may predate the write it must carry. The cached
// rows stay its delta base, so the desktop answers with only what changed. Pull to refresh joins a read
// already out instead, so it never cancels the one a write awaits.
export function useHomeAgentRefresh(
  queryClient: QueryClient,
  allClientsRef: { current: readonly HomeAllClientsEntry[] }
) {
  const refetchHostAgents = useCallback(
    async (hostId: string, cancelRefetch = true): Promise<void> => {
      const entry = allClientsRef.current.find((candidate) => candidate.hostId === hostId)
      if (entry?.client.getState() !== 'connected') {
        return
      }
      await queryClient
        .refetchQueries(
          { queryKey: homeWorktreeCountsKey(hostId), exact: true },
          { cancelRefetch, throwOnError: false }
        )
        .catch(() => undefined)
      // Resolves once observers hold the answer, so the write's guess isn't dropped a frame early.
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    },
    [queryClient]
  )
  const refreshAgents = useCallback(async (): Promise<void> => {
    // Pull-to-refresh redials hosts that are down (restarting backoff), never one mid-dial.
    for (const entry of allClientsRef.current) {
      const state = entry.client.getState()
      if (state === 'disconnected' || state === 'reconnecting') {
        entry.client.notifyForeground('app-resume')
      }
    }
    await Promise.all(
      allClientsRef.current.map(async (entry) => {
        if (entry.client.getState() !== 'connected') {
          return
        }
        // Pull-to-refresh also recovers missed relay notices (WSL rows, relayed servers) or failed reads.
        const relayFamilies = [homeWslHostsQuery, homeWslHostRowsQuery, homeRelayedServersQuery]
        await Promise.all([
          refetchHostAgents(entry.hostId, false),
          ...relayFamilies.map((query) =>
            queryClient.refetchQueries(
              { queryKey: [...hostScopeKey(entry.hostId), query.family], type: 'active' },
              { cancelRefetch: false, throwOnError: false }
            )
          )
        ])
      })
    )
  }, [queryClient, refetchHostAgents])

  return { refetchHostAgents, refreshAgents }
}
