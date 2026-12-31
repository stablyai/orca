import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { folderWorkspaceRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { walkProjectGroupTree } from '#shared/sidebar-list/sections/project-group-tree'
import {
  buildProjectGroupingIndex,
  buildProjectSections
} from '#shared/sidebar-list/sections/project-section-grouping'
import { getLogicalRepoOrderRankById } from '#shared/sidebar-list/sections/project-section-order'
import {
  HOST_LIST_TARGET,
  NO_HOST_LIST_INPUT,
  type HostRepoCatalog
} from '../../host-screen/catalog/host-list-queries'
import {
  hostProjectSectionsQuery,
  type HostProjectSections
} from '../../host-screen/catalog/use-host-project-sections'
import { hostObserverOptions } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { buildProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { homeProjectGrouping, homeRepoKey } from './home-project-grouping'

/** A computer's repo ids in its sidebar's manual order, each group's folder workspaces at its header. */
function servedSidebarOrder({ sections, groups }: HostProjectSections): string[] {
  if (!sections) {
    return []
  }
  const { repos, grouping, projectGroups, repoOrder } = buildProjectSectionCatalog(
    sections,
    [],
    groups ?? [],
    null,
    'manual'
  )
  const entries = buildProjectSections({
    items: [],
    repoIdOf: (row: Worktree) => row.repoId,
    repoMap: new Map(repos.map((repo) => [repo.id, repo])),
    projectIndex: buildProjectGroupingIndex(grouping ?? undefined),
    placeholderRepoIds: repos.map((repo) => repo.id),
    repoOrder,
    projectOrderBy: 'manual'
  })
  const ids: string[] = []
  const addProjects = (projects: typeof entries): void => {
    for (const [, { repoIds }] of projects) {
      ids.push(...repoIds)
    }
  }
  // Without groups the sidebar ignores a leftover projectGroupOrder.
  if (projectGroups.length === 0) {
    addProjects(entries)
    return ids
  }
  walkProjectGroupTree(
    {
      entries,
      projectGroups,
      folderCountByGroupId: new Map(),
      projectOrderBy: 'manual',
      repoOrder
    },
    {
      group: (group) => {
        ids.push(folderWorkspaceRepoId(group.id))
        return true
      },
      projects: addProjects
    }
  )
  return ids
}

/** repo.list order is the sidebar's only while no drag has gone to group ranks instead. */
function ungroupedCatalogOrder(catalog: HostRepoCatalog['catalog'] | null): string[] {
  const grouped = catalog?.some(
    (repo) => repo.projectGroupId != null || repo.projectGroupOrder != null
  )
  return catalog && !grouped ? catalog.map((repo) => repo.id) : []
}

function homeProjectOrder(
  catalogs: Readonly<Record<string, { catalog: HostRepoCatalog['catalog'] | null }>>,
  servedOrders: Readonly<Record<string, readonly string[]>>
): Map<string, number> | undefined {
  if (!Object.values(servedOrders).some((order) => order.length > 0)) {
    return undefined
  }
  return getLogicalRepoOrderRankById(
    Object.entries(catalogs).flatMap(([computer, { catalog }]) => {
      const served = servedOrders[computer]
      return (served?.length ? served : ungroupedCatalogOrder(catalog)).map((id) =>
        homeRepoKey(computer, id)
      )
    })
  )
}

function servedProjects(data: HostProjectSections, manual: boolean) {
  const { sections } = data
  return {
    model: sections ? { projects: sections.projects, projectHostSetups: sections.setups } : null,
    order: manual ? servedSidebarOrder(data) : []
  }
}

/** Reuse cached sections in every view; only manual ordering requests them. */
export function useHomeProjects(args: {
  targets: readonly { hostId: string; client: RpcClient | null }[]
  catalogs: Parameters<typeof homeProjectOrder>[0]
  active: boolean
  /** Whether the list is drawn in manual project order. */
  manual: boolean
}) {
  const { targets, catalogs, active, manual } = args
  const queries = useMemo(
    () =>
      targets.map(({ hostId, client }) => ({
        ...hostObserverOptions(
          hostProjectSectionsQuery,
          client,
          hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        ),
        select: (data: HostProjectSections) => servedProjects(data, manual),
        enabled: active && manual
      })),
    [targets, active, manual]
  )
  const combine = useCallback(
    (results: QueryObserverResult<ReturnType<typeof servedProjects>>[]) => ({
      models: Object.fromEntries(
        targets.map(({ hostId }, i) => [hostId, results[i]?.data?.model ?? null])
      ),
      orders: Object.fromEntries(
        targets.map(({ hostId }, i) => [hostId, results[i]?.data?.order ?? []])
      )
    }),
    [targets]
  )
  const { models, orders } = useQueries({ queries, combine, subscribed: active })
  return useMemo(
    () => ({
      grouping: homeProjectGrouping(catalogs, models),
      repoOrder: manual ? homeProjectOrder(catalogs, orders) : undefined
    }),
    [manual, catalogs, models, orders]
  )
}
