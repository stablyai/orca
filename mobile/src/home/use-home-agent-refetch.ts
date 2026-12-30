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
import { groupImagesQuery } from './workspaces/use-home-project-group-icons'

const AGENT_REFRESH_FAMILIES = [
  hostRepoCatalogQuery.family,
  homeWslHostsQuery.family,
  homeWslHostRowsQuery.family,
  groupImagesQuery.family
] as const

const FEED_BOT_REFRESH_FAMILIES = [homeBotsQuery.family, activityBotItemsQuery.family] as const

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
      const exact = queryKey[2] !== homeWslHostRowsQuery.family
      await queryClient
        .refetchQueries({ queryKey, exact }, { cancelRefetch, throwOnError: false })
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
  const refresh = useCallback(
    async (options?: { hostId?: string | null; includeBots?: boolean }): Promise<void> => {
      const hostId = options?.hostId ?? null
      const targets =
        hostId === null
          ? clientsRef.current
          : clientsRef.current.filter((entry) => entry.hostId === hostId)
      const families = options?.includeBots
        ? [...AGENT_REFRESH_FAMILIES, ...FEED_BOT_REFRESH_FAMILIES]
        : AGENT_REFRESH_FAMILIES
      // Pull-to-refresh redials hosts that are down (restarting backoff), never one mid-dial.
      for (const entry of targets) {
        const state = entry.client.getState()
        if (state === 'disconnected' || state === 'reconnecting') {
          entry.client.notifyForeground('app-resume')
        }
      }
      await Promise.all(
        targets.map(async (entry) => {
          if (entry.client.getState() !== 'connected') {
            return
          }
          // Recover missed notifications and failed reads only for lists on screen.
          await Promise.all([
            refetchHostAgents(entry.hostId, false),
            ...families.map((family) =>
              queryClient.refetchQueries(
                { queryKey: [...hostScopeKey(entry.hostId), family], type: 'active' },
                { cancelRefetch: false, throwOnError: false }
              )
            )
          ])
        })
      )
    },
    [clientsRef, queryClient, refetchHostAgents]
  )
  const refreshAgents = useCallback((hostId?: string | null) => refresh({ hostId }), [refresh])
  const refreshFeed = useCallback(async (): Promise<void> => {
    // Mark unobserved past-cap bot-item entries stale; refresh refetches active ones.
    await queryClient.invalidateQueries({
      queryKey: ['orca'],
      predicate: ({ queryKey }) => queryKey[2] === activityBotItemsQuery.family,
      type: 'inactive',
      refetchType: 'none'
    })
    await refresh({ includeBots: true })
  }, [queryClient, refresh])
  return { refreshAgents, refreshFeed, refetchWrittenAgents }
}
