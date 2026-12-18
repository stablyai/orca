import { useQueries, type QueryObserverResult } from '@tanstack/react-query'
import { useCallback, useMemo } from 'react'
import {
  folderWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../src/shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../src/shared/execution-host/execution-host'
import { resolveHostDisplay } from '../../../../src/shared/execution-host/host-display-resolution'
import { indexHiddenProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import { summarizeActiveWorkspaceFilters } from '../../../../src/shared/workspace-view/workspace-row-filters'
import {
  HOST_LIST_TARGET,
  hostRepoCatalogQuery,
  NO_HOST_LIST_INPUT,
  type HostRepoCatalog
} from '../../host-screen/catalog/host-list-queries'
import { classifyLegacyHostName } from '../../host-catalog/host-name-identity'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { hostObserverOptions } from '../../query/host-query'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { getMobileWorkspaceLineageGroupKey } from '../../worktree/agent-lineage/mobile-workspace-lineage'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { buildProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import { buildFilterRepos } from '../../worktree/repositories/workspace-filter-repos'
import type { WorktreeHostContextOf } from '../../worktree/row-presentation/worktree-host-context-labels'
import { buildSectionRepoMap } from '../../worktree/workspace-list/section-repo-map'
import { buildMobileWorkspacePlan } from '../../worktree/workspace-list/workspace-list-sections'
import type {
  Section,
  SectionRepo,
  Worktree
} from '../../worktree/workspace-list/workspace-list-types'
import { rowFiltersForView } from '../../worktree/workspace-list/workspace-view-settings'
import type { HomeWorkspaceView } from './home-workspace-view'

type HomeHost = { hostId: string; client: RpcClient | null }

const NO_PINS = new Set<string>()

export function homeComputerTitle(host: HostProfile): string {
  const identity = classifyLegacyHostName(host)
  return resolveHostDisplay({
    name: identity.personalName ?? identity.name ?? '',
    machineName: host.lastKnownMachineName ?? null,
    platform: host.lastKnownHostPlatform ?? null,
    machine: host.lastKnownHostMachine ?? null
  }).title
}

// Image icons need the host's data URLs, which only its own list fetches; the rest draw as is.
function catalogRepos(catalog: HostRepoCatalog | undefined): SectionRepo[] {
  return (catalog?.catalog ?? []).map((repo) => ({
    id: repo.id,
    displayName: repo.displayName,
    path: repo.path ?? repo.id,
    executionHostId: getRepoExecutionHostId(repo),
    ...(typeof repo.hiddenAt === 'number' ? { hiddenAt: repo.hiddenAt } : {}),
    ...(repo.kind === 'folder' || repo.kind === 'git' ? { kind: repo.kind } : {}),
    ...(repo.badgeColor ? { badgeColor: repo.badgeColor } : {}),
    ...(repo.repoIcon && repo.repoIcon.type !== 'image' ? { repoIcon: repo.repoIcon } : {})
  }))
}

/** Each connected computer's repos, as its own list reads them. */
function useComputerRepos(
  homeHosts: readonly HomeHost[],
  subscribed: boolean
): Readonly<Record<string, readonly SectionRepo[]>> {
  const queries = useMemo(
    () =>
      homeHosts.map((host) => ({
        refetchInterval: 60_000,
        ...hostObserverOptions(
          hostRepoCatalogQuery,
          host.client,
          host.hostId,
          HOST_LIST_TARGET,
          NO_HOST_LIST_INPUT
        )
      })),
    [homeHosts]
  )
  const combine = useCallback(
    (results: QueryObserverResult<HostRepoCatalog>[]) =>
      Object.fromEntries(homeHosts.map(({ hostId }, at) => [hostId, results[at]?.data])),
    [homeHosts]
  )
  const catalogs = useQueries({ queries, combine, subscribed })
  return useMemo(
    () =>
      Object.fromEntries(
        Object.entries(catalogs).map(([hostId, catalog]) => [hostId, catalogRepos(catalog)])
      ),
    [catalogs]
  )
}

/** Home's workspace sections: every shown computer's rows, planned as one desktop's list is. */
export function useHomeWorkspaceSections(args: {
  hosts: readonly HostProfile[]
  homeHosts: readonly HomeHost[]
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  value: HomeWorkspaceView
  search: string
  active: boolean
}) {
  const t = useMobileTranslation()
  const { hosts, worktreeInfo, value, search } = args
  const { view, groupByComputer } = value
  const visibleComputerIds = useMemo(() => {
    const ids = hosts
      .filter((host) => value.visibleComputerIds?.includes(host.id))
      .map((host) => host.id)
    return ids.length && ids.length < hosts.length ? ids : null
  }, [hosts, value.visibleComputerIds])
  const reposByComputer = useComputerRepos(args.homeHosts, args.active)

  const shown = useMemo(
    () =>
      hosts.filter((host) => visibleComputerIds === null || visibleComputerIds.includes(host.id)),
    [hosts, visibleComputerIds]
  )
  const titles = useMemo(
    () => new Map(hosts.map((host) => [host.id, homeComputerTitle(host)])),
    [hosts]
  )
  const { rows, computerOf, rowsByComputer, originals } = useMemo(() => {
    const byComputer = new Map<string, Worktree[]>()
    const owner = new WeakMap<Worktree, string>()
    const originals = new WeakMap<Worktree, Worktree>()
    for (const host of shown) {
      // Scope lineage before planning. Keep folder: prefixes and restore wire IDs before rendering.
      const scope = (id: string) => `${id}\u0000${host.id}`
      const listed = (worktreeInfo[host.id]?.workspaces ?? []).map((row) => {
        const edge =
          row.workspaceLineage ??
          (!row.hostId || row.hostId === LOCAL_EXECUTION_HOST_ID
            ? worktreeInfo[host.id]?.workspaceLineage?.[workspaceKeyOfRow(row.worktreeId)]
            : undefined)
        const scoped = {
          ...row,
          worktreeId: scope(row.worktreeId),
          ...(row.parentWorktreeId ? { parentWorktreeId: scope(row.parentWorktreeId) } : {}),
          ...(typeof edge?.parentWorkspaceKey === 'string' &&
          edge.parentWorkspaceKey.startsWith('folder:')
            ? {
                workspaceLineage: {
                  ...edge,
                  parentWorkspaceKey: folderWorkspaceKey(
                    scope(edge.parentWorkspaceKey.slice('folder:'.length))
                  ),
                  parentInstanceId: edge.parentInstanceId
                    ? scope(edge.parentInstanceId)
                    : edge.parentInstanceId
                }
              }
            : {})
        }
        originals.set(scoped, row)
        owner.set(scoped, host.id)
        owner.set(row, host.id)
        return scoped
      })
      byComputer.set(host.id, listed)
    }
    return {
      originals,
      rows: [...byComputer.values()].flat(),
      computerOf: owner,
      rowsByComputer: byComputer
    }
  }, [shown, worktreeInfo])

  const allRepos = useMemo(
    () => shown.flatMap((host) => reposByComputer[host.id] ?? []),
    [shown, reposByComputer]
  )
  const repoHostIdByRepoId = useMemo(
    () => new Map(allRepos.map((repo) => [repo.id, getRepoExecutionHostId(repo)])),
    [allRepos]
  )
  const projectCatalog = useMemo(
    () => buildProjectSectionCatalog(null, allRepos, [], null, view.projectOrderBy),
    [allRepos, view.projectOrderBy]
  )
  const hiddenProjects = useMemo(
    () => indexHiddenProjects(projectCatalog.repos, LOCAL_EXECUTION_HOST_ID),
    [projectCatalog.repos]
  )
  const uniqueRepos = useMemo(() => buildFilterRepos(allRepos, rows, t), [allRepos, rows, t])
  const repoById = useMemo(
    () => buildSectionRepoMap(projectCatalog.repos, rows, t),
    [projectCatalog.repos, rows, t]
  )
  // Rows name their computer once more than one is listed, unless their section already does.
  const nameComputers = shown.length > 1 && !groupByComputer
  const hostContextOf = useMemo<WorktreeHostContextOf>(
    () => (row) => {
      const computer = computerOf.get(row)
      return nameComputers && computer ? { hostContextLabel: titles.get(computer) } : undefined
    },
    [computerOf, nameComputers, titles]
  )
  const collapsedGroups = useMemo(() => new Set(view.collapsedGroups), [view.collapsedGroups])
  const filters = useMemo(() => rowFiltersForView(view), [view])

  const rawSections = useMemo((): Section[] => {
    const plan = (planned: Worktree[], groupMode: typeof view.groupBy) =>
      buildMobileWorkspacePlan(
        t,
        planned,
        view.sortBy,
        filters,
        search,
        groupMode,
        NO_PINS,
        projectCatalog,
        view.workspaceStatuses,
        undefined,
        false,
        repoHostIdByRepoId
      )
        .render(collapsedGroups, hostContextOf)
        .map((section) => ({
          ...section,
          data: section.data.map(({ row, view }) => ({
            row: originals.get(row) ?? row,
            view: { ...view, lineageGroupKey: getMobileWorkspaceLineageGroupKey(row) }
          }))
        }))
    if (!groupByComputer) {
      return plan(rows, view.groupBy).filter((section) => section.data.length > 0)
    }
    return shown.flatMap((host): Section[] => {
      // A computer that hasn't answered has no rows to count, so it gets no header.
      if (!worktreeInfo[host.id]?.workspaces) {
        return []
      }
      const data = plan(rowsByComputer.get(host.id) ?? [], 'none').flatMap(
        (section) => section.data
      )
      return data.length === 0
        ? []
        : [{ key: `computer:${host.id}`, title: titles.get(host.id) ?? '', data }]
    })
  }, [
    t,
    rows,
    rowsByComputer,
    originals,
    worktreeInfo,
    shown,
    titles,
    view.groupBy,
    view.sortBy,
    view.workspaceStatuses,
    filters,
    search,
    projectCatalog,
    repoHostIdByRepoId,
    collapsedGroups,
    hostContextOf,
    groupByComputer
  ])
  const searching = search.trim().length > 0
  const sections = useMemo(
    () =>
      searching
        ? rawSections
        : rawSections.map((section) =>
            collapsedGroups.has(section.collapseKey ?? section.key)
              ? { ...section, data: [] }
              : section
          ),
    [rawSections, collapsedGroups, searching]
  )
  const summary = useMemo(
    () =>
      summarizeActiveWorkspaceFilters(
        view.filters,
        uniqueRepos.map((repo) => repo.id),
        hiddenProjects.isProjectHidden
      ),
    [view.filters, uniqueRepos, hiddenProjects]
  )
  return {
    visibleComputerIds,
    sections,
    rawSections,
    rows,
    computerOf,
    collapsedGroups,
    uniqueRepos,
    repoById,
    projectOrderBy: projectCatalog.projectOrderBy,
    activeFilterCount: summary.activeFilterCount + (visibleComputerIds === null ? 0 : 1),
    showClearProjectFilter: summary.showClearProjectFilter
  }
}
