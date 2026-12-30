import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { hostObserverOptions } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  hostRepoCatalogQuery,
  type HostRepoCatalog
} from '../../host-screen/catalog/host-list-queries'
import { projectGroupIdFromRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import { getRepoExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'

export function homeRepoKey(computer: string, repoId: string): string {
  return JSON.stringify([computer, repoId])
}

/** The project group whose folder workspaces list under this repo key, or null for a real project. */
export function homeProjectGroupId(repoKey: string): string | null {
  const [, repoId]: unknown[] = JSON.parse(repoKey)
  return typeof repoId === 'string' ? projectGroupIdFromRepoId(repoId) : null
}

// Image icons need the host's data URLs, which only its own list fetches; the rest draw as is.
export function catalogRepos(
  computer: string,
  catalog: HostRepoCatalog['catalog'] | null
): SectionRepo[] {
  return (catalog ?? []).map((repo) => ({
    id: homeRepoKey(computer, repo.id),
    displayName: repo.displayName,
    path: repo.path ?? repo.id,
    executionHostId: getRepoExecutionHostId(repo),
    ...(typeof repo.hiddenAt === 'number' ? { hiddenAt: repo.hiddenAt } : {}),
    ...(repo.kind === 'folder' || repo.kind === 'git' ? { kind: repo.kind } : {}),
    ...(repo.badgeColor ? { badgeColor: repo.badgeColor } : {}),
    ...(repo.repoIcon && repo.repoIcon.type !== 'image' ? { repoIcon: repo.repoIcon } : {})
  }))
}

export function useHomeRepoCatalogs(
  targets: readonly { hostId: string; client: RpcClient }[],
  active: boolean
) {
  const queries = useMemo(
    () =>
      targets.map(({ hostId, client }) => ({
        ...hostObserverOptions(
          hostRepoCatalogQuery,
          client,
          hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        ),
        enabled: active
      })),
    [targets, active]
  )
  const combine = useCallback(
    (results: QueryObserverResult<HostRepoCatalog>[]) =>
      Object.fromEntries(
        targets.map(({ hostId }, i) => [
          hostId,
          {
            catalog: results[i]?.data?.catalog ?? null,
            repoIconIds: results[i]?.data?.repoIconIds ?? {},
            pending: results[i]?.isPending === true
          }
        ])
      ),
    [targets]
  )
  return useQueries({ queries, combine, subscribed: active })
}
