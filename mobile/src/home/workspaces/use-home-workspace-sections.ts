import { useMemo } from 'react'
import {
  folderWorkspaceKey,
  workspaceKeyOfRow
} from '../../../../src/shared/workspace/identity/workspace-scope'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../src/shared/execution-host/execution-host'
import { resolveHostDisplay } from '../../../../src/shared/execution-host/host-display-resolution'
import { isCrossStoreWorkspaceLineage } from '../../../../src/shared/worktree/lineage/cross-store-lineage-records'
import { indexHiddenProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import { summarizeActiveWorkspaceFilters } from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useHomeProjectOrder } from './use-home-project-order'
import { useHomeProjectGroupIcons } from './use-home-project-group-icons'
import {
  homeProjectGroupId,
  homeRepoKey,
  catalogRepos,
  useHomeRepoCatalogs
} from './use-home-repo-catalogs'
import { classifyLegacyHostName } from '../../host-catalog/host-name-identity'
import type { HostProfile } from '../../host-catalog/host-profile'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import {
  getMobileWorkspaceLineageGroupKey,
  type MobileLineageScope
} from '../../worktree/agent-lineage/mobile-workspace-lineage'
import { listedWorkspaces, type HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { buildProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import { buildFilterRepos } from '../../worktree/repositories/workspace-filter-repos'
import type { WorktreeHostContextOf } from '../../worktree/row-presentation/worktree-host-context-labels'
import { buildSectionRepoMap } from '../../worktree/workspace-list/section-repo-map'
import { buildMobileWorkspacePlan } from '../../worktree/workspace-list/workspace-list-sections'
import type { Section, Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { rowFiltersForView } from '../../worktree/workspace-list/workspace-view-settings'
import type { HomeWorkspaceView } from './home-workspace-view'

const NO_PINS = new Set<string>()

/** A folder workspace's id is its lineage instance, so scoping the row's id scopes the instance too. */
function scopeCrossStoreParent(
  record: Worktree['crossStoreParent'],
  scope: (id: string) => string
): Worktree['crossStoreParent'] {
  if (!isCrossStoreWorkspaceLineage(record)) {
    return undefined
  }
  const scopeInstance = (key: string, id: string) => (key.startsWith('folder:') ? scope(id) : id)
  const { childWorkspaceKey, childInstanceId, parent } = record
  return {
    ...record,
    childWorkspaceKey: workspaceKeyOfRow(scope(childWorkspaceKey)),
    childInstanceId: scopeInstance(childWorkspaceKey, childInstanceId),
    parent: { ...parent, instanceId: scopeInstance(parent.workspaceKey, parent.instanceId) }
  }
}

export function homeComputerTitle(host: HostProfile): string {
  const identity = classifyLegacyHostName(host)
  return resolveHostDisplay({
    name: identity.personalName ?? identity.name ?? '',
    machineName: host.lastKnownMachineName ?? null,
    platform: host.lastKnownHostPlatform ?? null,
    machine: host.lastKnownHostMachine ?? null
  }).title
}

/** Home's workspace sections: every shown computer's rows, planned as one desktop's list is. */
export function useHomeWorkspaceSections(args: {
  hosts: readonly HostProfile[]
  clients: readonly { hostId: string; client: RpcClient }[]
  active: boolean
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  value: HomeWorkspaceView
  search: string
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

  const shown = useMemo(
    () =>
      hosts.filter((host) => visibleComputerIds === null || visibleComputerIds.includes(host.id)),
    [hosts, visibleComputerIds]
  )
  const { clients, active } = args
  const targets = useMemo(
    () =>
      clients.filter(({ hostId }) => {
        const info = worktreeInfo[hostId]
        return (
          (info?.rows?.length || info?.wslWorkspaces?.length) &&
          shown.some((host) => host.id === hostId)
        )
      }),
    [clients, worktreeInfo, shown]
  )
  const catalogs = useHomeRepoCatalogs(targets, active)
  const repoOrder = useHomeProjectOrder({
    targets,
    catalogs,
    active,
    manual: view.groupBy === 'repo' && !groupByComputer && view.projectOrderBy !== 'recent'
  })
  const projectGroupIcons = useHomeProjectGroupIcons({
    targets,
    catalogs,
    active,
    byProject: view.groupBy === 'repo' && !groupByComputer
  })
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
      const info = worktreeInfo[host.id]
      if (!info?.rows || catalogs[host.id]?.pending) {
        continue
      }
      const listed = listedWorkspaces(info).map((row) => {
        const edge =
          row.workspaceLineage ??
          (!row.hostId || row.hostId === LOCAL_EXECUTION_HOST_ID
            ? worktreeInfo[host.id]?.workspaceLineage?.[workspaceKeyOfRow(row.worktreeId)]
            : undefined)
        const scoped = {
          ...row,
          worktreeId: scope(row.worktreeId),
          repoId: homeRepoKey(host.id, row.repoId),
          crossStoreParent: scopeCrossStoreParent(row.crossStoreParent, scope),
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
  }, [shown, worktreeInfo, catalogs])

  const lineageScopeOf = useMemo(() => {
    const scopes = new Map<string | undefined, MobileLineageScope>()
    for (const { id } of shown) {
      scopes.set(id, {
        key: id,
        stores: worktreeInfo[id]?.lineageStores ?? { ownInstallationId: undefined, servers: [] }
      })
    }
    return (row: Worktree) => scopes.get(computerOf.get(row))
  }, [shown, worktreeInfo, computerOf])

  const allRepos = useMemo(
    () => Object.entries(catalogs).flatMap(([id, data]) => catalogRepos(id, data.catalog)),
    [catalogs]
  )
  const repoHostIdByRepoId = useMemo(
    () => new Map(allRepos.map((repo) => [repo.id, getRepoExecutionHostId(repo)])),
    [allRepos]
  )
  const projectCatalog = useMemo(
    () => ({
      ...buildProjectSectionCatalog(null, allRepos, [], null, view.projectOrderBy),
      repoOrder
    }),
    [allRepos, view.projectOrderBy, repoOrder]
  )
  const hiddenProjects = useMemo(
    () => indexHiddenProjects(projectCatalog.repos, LOCAL_EXECUTION_HOST_ID),
    [projectCatalog.repos]
  )
  const repoById = useMemo(
    () => buildSectionRepoMap(projectCatalog.repos, rows, t),
    [projectCatalog.repos, rows, t]
  )
  // Every computer calls its own repos local, so same names are told apart one computer at a time.
  const uniqueRepos = useMemo(() => {
    const inCatalog = new Set(allRepos.map((repo) => repo.id))
    const standIns = [...repoById.values()].filter((repo) => !inCatalog.has(repo.id))
    return [
      ...Object.entries(catalogs).map(([id, data]) => [
        ...buildSectionRepoMap(catalogRepos(id, data.catalog), [], t).values()
      ]),
      standIns
    ].flatMap((repos) => buildFilterRepos(repos, [], t))
  }, [allRepos, catalogs, repoById, t])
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
      buildMobileWorkspacePlan({
        t,
        worktrees: planned,
        sortMode: view.sortBy,
        filters,
        search,
        groupMode,
        pinnedIds: NO_PINS,
        projectCatalog,
        workspaceStatuses: view.workspaceStatuses,
        repoHostIdByRepoId,
        lineageScopeOf
      })
        .render(collapsedGroups, hostContextOf)
        .map((section) => ({
          ...section,
          data: section.data.map(({ row, view }) => ({
            row: originals.get(row) ?? row,
            view: { ...view, lineageGroupKey: getMobileWorkspaceLineageGroupKey(row) }
          }))
        }))
    if (!groupByComputer) {
      return plan(rows, view.groupBy)
        .filter((section) => section.data.length > 0)
        .map((section) => {
          if (!section.repo || homeProjectGroupId(section.repo.id) === null) {
            return section
          }
          const icon = projectGroupIcons.get(section.repo.id)
          return { ...section, isProjectGroup: true, ...(icon ? { projectGroupIcon: icon } : {}) }
        })
    }
    return shown.flatMap((host): Section[] => {
      // A computer that hasn't answered has no rows to count, so it gets no header.
      if (!worktreeInfo[host.id]?.rows) {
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
    lineageScopeOf,
    collapsedGroups,
    hostContextOf,
    groupByComputer,
    projectGroupIcons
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
    loadingRepos: Object.values(catalogs).some((data) => data.pending),
    visibleComputerIds,
    sections,
    rawSections,
    rows,
    computerOf,
    lineageScopeOf,
    collapsedGroups,
    uniqueRepos,
    repoById,
    projectOrderBy: projectCatalog.projectOrderBy,
    activeFilterCount: summary.activeFilterCount + (visibleComputerIds === null ? 0 : 1),
    showClearProjectFilter: summary.showClearProjectFilter
  }
}
