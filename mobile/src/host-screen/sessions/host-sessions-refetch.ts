import { notifyManager, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { closedThreadsQuery } from '../../agents/threads/closed-threads-query'
import { hostScopeKey } from '../../query/host-query-key'
import { hostWorktreeCatalogKey } from '../catalog/host-list-queries'

/** Refetch callbacks that settle once TanStack delivers refreshed rows to observers. */
export function useHostSessionsRefetch(hostId: string) {
  const queryClient = useQueryClient()
  const refetchHost = useCallback(async () => {
    await queryClient
      .refetchQueries(
        { queryKey: hostWorktreeCatalogKey(hostId), exact: true },
        { cancelRefetch: true, throwOnError: false }
      )
      .catch(() => undefined)
    await new Promise<void>((resolve) => notifyManager.schedule(resolve))
  }, [hostId, queryClient])
  const refetchThreads = useCallback(
    async (_targetHostId: string, _executionHost?: ExecutionHostId) => {
      await queryClient
        .refetchQueries(
          { queryKey: [...hostScopeKey(hostId), closedThreadsQuery.family], type: 'active' },
          { cancelRefetch: true, throwOnError: false }
        )
        .catch(() => undefined)
      await refetchHost()
    },
    [hostId, queryClient, refetchHost]
  )
  const refetchClosedActive = useCallback(() => {
    void queryClient.refetchQueries(
      { queryKey: [...hostScopeKey(hostId), closedThreadsQuery.family], type: 'active' },
      { cancelRefetch: false, throwOnError: false }
    )
  }, [hostId, queryClient])
  return { refetchHost, refetchThreads, refetchClosedActive }
}
