import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { folderWorkspaceRepoId } from '../../../../src/shared/folder-workspaces/folder-workspace-worktree'
import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import type { RepoIcon } from '../../../../src/shared/repository/appearance/repo-icon'
import { MAX_REPO_ICON_IDS_PER_READ } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import {
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  type HostRepoCatalog
} from '../../host-screen/catalog/host-list-queries'
import {
  hostProjectSectionsQuery,
  type HostProjectSections
} from '../../host-screen/catalog/use-host-project-sections'
import {
  readHostMethodReply,
  sidebarRepoIconsRead
} from '../../host-screen/sidebar-feed/host-sidebar-feed-operations'
import { defineHostQuery, hostObserverOptions } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import {
  projectGroupIconIds,
  withProjectGroupImages
} from '../../worktree/project-sections/project-group-icons'
import { homeRepoKey } from './use-home-repo-catalogs'

type HomeTarget = { hostId: string; client: RpcClient }
type GroupImages = readonly (readonly [id: string, dataUrl: string])[]

const listedGroups = ({ sections, groups }: HostProjectSections): readonly ProjectGroup[] =>
  sections?.projectGroups ?? groups ?? []

// Ids name an image's content, so a loaded one is kept and only those the host could not draw are asked again.
export const groupImagesQuery = defineHostQuery<{ ids: string }, GroupImages>({
  family: 'project-group.images',
  fetch: async (client, _target, { ids }, loaded = []) => {
    const loadedIds = new Set(loaded.map(([id]) => id))
    const missing = ids.split(' ').filter((id) => !loadedIds.has(id))
    if (missing.length === 0) {
      return loaded
    }
    const reply = readHostMethodReply(
      await sidebarRepoIconsRead.request(client, { ids: missing }),
      sidebarRepoIconsRead.interpret
    )
    return reply.kind === 'answered'
      ? [
          ...loaded,
          ...reply.value.icons.flatMap(({ id, dataUrl }) =>
            dataUrl ? [[id, dataUrl] as const] : []
          )
        ]
      : loaded
  },
  staleTime: 5 * 60_000,
  gcTime: 30 * 60_000
})

/** Each computer's chosen project group icons, by the repo key Home lists the group's workspaces under. */
export function useHomeProjectGroupIcons(args: {
  targets: readonly HomeTarget[]
  catalogs: Readonly<Record<string, { repoIconIds: HostRepoCatalog['repoIconIds'] }>>
  active: boolean
  /** Whether the list is drawn under project headings. */
  byProject: boolean
}): ReadonlyMap<string, RepoIcon> {
  const { targets, catalogs, byProject } = args
  const enabled = args.active && byProject
  const groupQueries = useMemo(
    () =>
      targets.map(({ hostId, client }) => ({
        ...hostObserverOptions(
          hostProjectSectionsQuery,
          client,
          hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        ),
        select: listedGroups,
        enabled
      })),
    [targets, enabled]
  )
  const combineGroups = useCallback(
    (results: QueryObserverResult<readonly ProjectGroup[]>[]) =>
      targets.map(({ hostId }, i) => ({ hostId, groups: results[i]?.data ?? [] })),
    [targets]
  )
  const listed = useQueries({
    queries: groupQueries,
    combine: combineGroups,
    subscribed: args.active
  })

  const imageQueries = useMemo(
    () =>
      targets.flatMap(({ hostId, client }) => {
        const pairs = projectGroupIconIds(Object.entries(catalogs[hostId]?.repoIconIds ?? {}))
        const ids = [...new Set(pairs.map(([, id]) => id))].sort()
        return Array.from(
          { length: Math.ceil(ids.length / MAX_REPO_ICON_IDS_PER_READ) },
          (_, i) => ({
            ...hostObserverOptions(groupImagesQuery, client, hostId, HOST_LIST_TARGET, {
              ids: ids
                .slice(i * MAX_REPO_ICON_IDS_PER_READ, (i + 1) * MAX_REPO_ICON_IDS_PER_READ)
                .join(' ')
            }),
            enabled
          })
        )
      }),
    [targets, catalogs, enabled]
  )
  const combineImages = useCallback(
    (results: QueryObserverResult<GroupImages>[]) =>
      Object.fromEntries(results.flatMap(({ data }) => data ?? [])),
    []
  )
  const images = useQueries({
    queries: imageQueries,
    combine: combineImages,
    subscribed: args.active
  })

  return useMemo(() => {
    const icons = new Map<string, RepoIcon>()
    for (const { hostId, groups } of listed) {
      const ids = catalogs[hostId]?.repoIconIds ?? {}
      for (const { id, icon } of withProjectGroupImages(groups, (key) => images[ids[key] ?? ''])) {
        if (icon) {
          icons.set(homeRepoKey(hostId, folderWorkspaceRepoId(id)), icon)
        }
      }
    }
    return icons
  }, [listed, images, catalogs])
}
