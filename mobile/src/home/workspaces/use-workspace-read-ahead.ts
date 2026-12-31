import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import {
  HOST_LIST_TARGET,
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT
} from '../../host-screen/catalog/host-list-queries'
import { hostProjectSectionsQuery } from '../../host-screen/catalog/use-host-project-sections'
import { runAfterInteractions } from '../../platform/after-interactions'
import { prefetchHostQuery } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'

/** Reads each computer's projects once Home has its rows and is idle, so Workspaces opens complete. */
export function useWorkspaceReadAhead(
  allClients: readonly { hostId: string; client: RpcClient }[],
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>,
  homeFocused: boolean
): void {
  const queryClient = useQueryClient()
  const ready = allClients
    .filter(({ hostId }) => {
      const info = worktreeInfo[hostId]
      return info?.rows?.length || info?.wslWorkspaces?.length
    })
    .map(({ hostId }) => hostId)
    .join('\n')
  useEffect(() => {
    if (!homeFocused || !ready) {
      return undefined
    }
    const hosts = allClients.filter(({ hostId }) => ready.split('\n').includes(hostId))
    return runAfterInteractions(() => {
      for (const host of hosts) {
        const place = [host, HOST_LIST_TARGET, NO_HOST_LIST_INPUT] as const
        void prefetchHostQuery(queryClient, hostRepoCatalogQuery, ...place)
        void prefetchHostQuery(queryClient, hostProjectSectionsQuery, ...place)
      }
    }).cancel
  }, [allClients, homeFocused, queryClient, ready])
}
