import { useCallback, type RefObject } from 'react'
import { notifyManager, useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { activityBotItemsQuery } from '../activity/activity-bot-items-query'
import {
  homeWorktreeCountsKey,
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../host-screen/catalog/host-list-queries'
import { hostQueryKey, hostScopeKey } from '../query/host-query-key'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeBotsQuery } from './bots/home-bots-query'
import { homeWslHostRowsQuery, homeWslHostsQuery } from './home-wsl-host-queries'

const HOME_REFRESH_FAMILIES = [
  hostRepoCatalogQuery.family,
  homeWslHostsQuery.family,
  homeWslHostRowsQuery.family,
  homeBotsQuery.family,
  activityBotItemsQuery.family
] as const

/**
 * Re-reads one desktop's agents, or a host's it relays. A write's read is fresh, not one already out: that one
 * may predate the write it must carry. The cached rows stay its delta base, so the desktop answers with only
 * what changed. Pull to refresh joins a read already out instead, so it never cancels the one a write awaits.
 */
export function useHomeAgentRefetch(
  clientsRef: RefObject<readonly { hostId: string; client: RpcClient }[]>
) {
  const queryClient = useQueryClient()
  const refetch = useCallback(
    async (hostId: string, queryKey: QueryKey, cancelRefetch: boolean): Promise<void> => {
      const entry = clientsRef.current.find((candidate) => candidate.hostId === hostId)
      if (entry?.client.getState() !== 'connected') {
        return
      }
      await queryClient
        .refetchQueries({ queryKey, exact: true }, { cancelRefetch, throwOnError: false })
        .catch(() => undefined)
      // Resolves once observers hold the answer, so the write's guess isn't dropped a frame early.
      await new Promise<void>((resolve) => notifyManager.schedule(resolve))
    },
    [clientsRef, queryClient]
  )
  const refetchHostAgents = useCallback(
    (hostId: string, cancelRefetch = true) =>
      refetch(hostId, homeWorktreeCountsKey(hostId), cancelRefetch),
    [refetch]
  )
  const refetchWrittenAgents = useCallback(
    (hostId: string, executionHost?: ExecutionHostId) =>
      executionHost
        ? refetch(
            hostId,
            hostQueryKey(
              hostId,
              homeWslHostRowsQuery.family,
              { exec: executionHost },
              NO_HOST_LIST_INPUT
            ),
            true
          )
        : refetchHostAgents(hostId),
    [refetch, refetchHostAgents]
  )
  const refreshAgents = useCallback(async (): Promise<void> => {
    // Pull-to-refresh redials hosts that are down (restarting backoff), never one mid-dial.
    for (const entry of clientsRef.current) {
      const state = entry.client.getState()
      if (state === 'disconnected' || state === 'reconnecting') {
        entry.client.notifyForeground('app-resume')
      }
    }
    await Promise.all(
      clientsRef.current.map(async (entry) => {
        if (entry.client.getState() !== 'connected') {
          return
        }
        // Recover missed notifications and failed reads only for lists on screen.
        await Promise.all([
          refetchHostAgents(entry.hostId, false),
          ...HOME_REFRESH_FAMILIES.map((family) =>
            queryClient.refetchQueries(
              { queryKey: [...hostScopeKey(entry.hostId), family], type: 'active' },
              { cancelRefetch: false, throwOnError: false }
            )
          )
        ])
      })
    )
  }, [clientsRef, queryClient, refetchHostAgents])
  return { refreshAgents, refetchWrittenAgents }
}
