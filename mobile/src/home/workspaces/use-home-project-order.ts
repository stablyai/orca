import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import { folderWorkspaceRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import { getEffectiveProjectGroupManualRank } from '#shared/project/groups/project-groups'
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
import { homeRepoKey } from './use-home-repo-catalogs'

/** A computer's repo ids in its sidebar's manual order, each group's folder workspaces at its header. */
function servedSidebarOrder({ sections, groups }: HostProjectSections) {
  if (!sections) {
    return null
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
  const memberships: [string, string][] = []
  const addProjects = (projects: typeof entries): void => {
    for (const [, { repo, repoIds }] of projects) {
      // The desktop groups every checkout of a project under its chosen anchor.
      for (const id of repoIds) {
        ids.push(id)
        if (repo?.projectGroupId) {
          memberships.push([id, repo.projectGroupId])
        }
      }
    }
  }
  // Without groups the sidebar ignores a leftover projectGroupOrder.
  if (projectGroups.length === 0) {
    addProjects(entries)
    return { ids, projectGroups, memberships }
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
        const folder = folderWorkspaceRepoId(group.id)
        ids.push(folder)
        memberships.push([folder, group.id])
        return true
      },
      projects: addProjects
    }
  )
  return { ids, projectGroups, memberships }
}

/** repo.list order is the sidebar's only while no drag has gone to group ranks instead. */
function ungroupedCatalogOrder(catalog: HostRepoCatalog['catalog'] | null): string[] {
  const grouped = catalog?.some(
    (repo) => repo.projectGroupId != null || repo.projectGroupOrder != null
  )
  return catalog && !grouped ? catalog.map((repo) => repo.id) : []
}

type ServedOrder = ReturnType<typeof servedSidebarOrder>

function homeProjectOrder(
  catalogs: Readonly<Record<string, { catalog: HostRepoCatalog['catalog'] | null }>>,
  servedOrders: Readonly<Record<string, ServedOrder>>
): Map<string, number> | undefined {
  if (!Object.values(servedOrders).some((order) => order?.ids.length)) {
    return undefined
  }
  return getLogicalRepoOrderRankById(
    Object.entries(catalogs).flatMap(([computer, { catalog }]) => {
      const served = servedOrders[computer]?.ids
      return (served?.length ? served : ungroupedCatalogOrder(catalog)).map((id) =>
        homeRepoKey(computer, id)
      )
    })
  )
}

/** Group ids and manual ranks from two computers can coincide. Scope both like the projects. */
export function useHomeProjectOrder(args: {
  targets: readonly { hostId: string; client: RpcClient | null }[]
  catalogs: Parameters<typeof homeProjectOrder>[0]
  active: boolean
  byProject: boolean
}) {
  const { targets, catalogs, active, byProject } = args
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
        select: servedSidebarOrder,
        enabled: active && byProject
      })),
    [targets, active, byProject]
  )
  const combine = useCallback(
    (results: QueryObserverResult<ServedOrder>[]) =>
      Object.fromEntries(targets.map(({ hostId }, i) => [hostId, results[i]?.data ?? null])),
    [targets]
  )
  const servedOrders = useQueries({ queries, combine, subscribed: active })
  return useMemo(() => {
    const repoOrder = byProject ? homeProjectOrder(catalogs, servedOrders) : undefined
    const groupByRepo = new Map<string, string>()
    const projectGroups = Object.entries(servedOrders).flatMap(([computer, sidebar]) => {
      if (!byProject || !sidebar?.projectGroups.length) {
        return []
      }
      const scope = (id: string) => homeRepoKey(computer, id)
      for (const [repo, group] of sidebar.memberships) {
        groupByRepo.set(scope(repo), scope(group))
      }
      return sidebar.projectGroups.map((group) => ({
        ...group,
        id: scope(group.id),
        parentGroupId: group.parentGroupId ? scope(group.parentGroupId) : null,
        rootProjectOrder: getEffectiveProjectGroupManualRank(
          { id: scope(folderWorkspaceRepoId(group.id)) },
          repoOrder
        )
      }))
    })
    return { repoOrder, projectGroups, groupByRepo }
  }, [byProject, catalogs, servedOrders])
}
