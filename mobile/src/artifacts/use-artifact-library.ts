import { useInfiniteQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { runRpcOperation } from '../transport/rpc/rpc-operation'
import { artifactList } from './artifact-list'
import { checkArtifactAvailability, type ArtifactOffer } from './use-artifact-hosts'

export class ArtifactAvailabilityError extends Error {}

export function useArtifactLibrary(
  hostId: string,
  visible: boolean,
  isCurrent: ArtifactOffer['isCurrent']
) {
  const { client, clientId } = useHostClient(hostId)
  const queryClient = useQueryClient()
  const queryKey = ['mobile-artifacts', hostId, clientId]
  const query = useInfiniteQuery({
    queryKey,
    enabled: visible && !!client,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
    initialPageParam: '',
    queryFn: async ({ pageParam, signal }) => {
      if (!client) {
        throw new Error('Disconnected')
      }
      if (!isCurrent(hostId, client)) {
        const session = await checkArtifactAvailability(client).catch(() => null)
        if (
          !session ||
          signal.aborted ||
          client.getState() !== 'connected' ||
          session.connectedAt !== client.getLastConnectedAt() ||
          session.generation !== client.getGeneration?.()
        ) {
          throw new ArtifactAvailabilityError('Artifacts unavailable')
        }
        if (!session.enabled) {
          return { status: 'disabled' } as const
        }
      }
      return runRpcOperation(client, artifactList, pageParam ? { cursor: pageParam } : {}, {
        signal,
        failWhenDisconnected: true,
        timeoutMs: 65000
      })
    },
    getNextPageParam: (page, _pages, _last, cursors) => {
      const cursor = page.status === 'ok' && page.value.nextCursor
      return cursor && !cursors.includes(cursor) ? cursor : undefined
    }
  })
  const pages = query.data?.pages
  const { isFetching, refetch } = query
  const refresh = () => {
    if (isFetching) {
      return
    }
    // Refresh starts a new cursor chain instead of replaying every previously loaded page.
    if (pages && pages.length > 1) {
      queryClient.setQueryData<InfiniteData<unknown>>(queryKey, (data) =>
        data
          ? { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) }
          : undefined
      )
    }
    void refetch({ cancelRefetch: false })
  }
  return { query, pages, refresh }
}
