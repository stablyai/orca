import { useCallback, type RefObject } from 'react'
import { notifyManager, useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { ExecutionHostId } from '../../../src/shared/execution-host/execution-host'
import { homeWorktreeCountsKey, NO_HOST_LIST_INPUT } from '../host-screen/catalog/host-list-queries'
import { hostQueryKey } from '../query/host-query-key'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { homeWslHostRowsQuery } from './home-wsl-host-queries'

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
  return { refetchHostAgents, refetchWrittenAgents }
}
