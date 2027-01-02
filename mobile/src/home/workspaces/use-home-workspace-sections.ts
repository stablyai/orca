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
import {
  prepareNameSearchQuery,
  withNameSearchTypos,
  type NameSearchQuery
} from '#shared/palette-match/name-search-match'
import { summarizeActiveWorkspaceFilters } from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { useHomeProjectOrder } from './use-home-project-order'
import { homeRepoKey, catalogRepos, useHomeRepoCatalogs } from './use-home-repo-catalogs'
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

/** The computers a saved filter still names, or every one once it names none. */
export function shownComputers<T extends { id: string }>(
  hosts: readonly T[],
  visibleComputerIds: readonly string[] | null
): readonly T[] {
  const named = hosts.filter(({ id }) => visibleComputerIds?.includes(id))
  return named.length > 0 ? named : hosts
}

/** Home's workspace sections: every shown computer's rows, planned as one desktop's list is. */
export function useHomeWorkspaceSections(args: {
  hosts: readonly HostProfile[]
  clients: readonly { hostId: string; client: RpcClient }[]
  active: boolean
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  answering: ReadonlySet<string>
  value: HomeWorkspaceView
  search: string
}) {
  const t = useMobileTranslation()
  const { hosts, worktreeInfo, answering, value, search } = args
  const { view, groupByComputer } = value
  const shown = useMemo(
    () => shownComputers(hosts, value.visibleComputerIds),
    [hosts, value.visibleComputerIds]
  )
  const visibleComputerIds = useMemo(
    () => (shown.length < hosts.length ? shown.map((host) => host.id) : null),
    [shown, hosts]
  )
  const { clients, active } = args
  // One whose connection is gone still has its projects in memory, to group its kept rows by.
  const targets = useMemo(
    () =>
      shown.flatMap(({ id: hostId }) => {
        const info = worktreeInfo[hostId]
        return info?.rows?.length || info?.wslWorkspaces?.length
          ? [{ hostId, client: clients.find((entry) => entry.hostId === hostId)?.client ?? null }]
          : []
      }),
    [clients, worktreeInfo, shown]
  )
  const catalogs = useHomeRepoCatalogs(targets, active)
  const { repoOrder, projectGroups, groupByRepo } = useHomeProjectOrder({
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
      if (!info?.rows) {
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
  }, [shown, worktreeInfo])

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
  const repoById = useMemo(() => {
    // A computer can answer project.sections before repo.list, while rows still supply their labels.
    const repos = buildSectionRepoMap(allRepos, rows, t)
    for (const [id, projectGroupId] of groupByRepo) {
      const repo = repos.get(id)
      if (repo) {
        repos.set(id, { ...repo, projectGroupId })
      }
    }
    return repos
  }, [allRepos, rows, t, groupByRepo])
  const projectCatalog = useMemo(
    () => ({
      ...buildProjectSectionCatalog(null, [...repoById.values()], [], null, view.projectOrderBy),
      projectGroups,
      repoOrder
    }),
    [repoById, view.projectOrderBy, repoOrder, projectGroups]
  )
  const hiddenProjects = useMemo(
    () => indexHiddenProjects(allRepos, LOCAL_EXECUTION_HOST_ID),
    [allRepos]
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
  // When none answers, the tab's title says so once.
  const someAnswer = shown.some((host) => answering.has(host.id))
  const hostContextOf = useMemo<WorktreeHostContextOf>(
    () => (row) => {
      const computer = computerOf.get(row)
      return computer
        ? {
            hostContextLabel: nameComputers ? titles.get(computer) : undefined,
            ...(someAnswer && !answering.has(computer)
              ? { hostContextHealthLabel: t('agents.sections.offline', 'Offline') }
              : {})
          }
        : undefined
    },
    [answering, computerOf, nameComputers, someAnswer, t, titles]
  )
  const collapsedGroups = useMemo(() => new Set(view.collapsedGroups), [view.collapsedGroups])
  const filters = useMemo(() => rowFiltersForView(view), [view])

  const rawSections = useMemo((): Section[] => {
    const homeSections = (query: NameSearchQuery | null): Section[] => {
      const plan = (planned: Worktree[], groupMode: typeof view.groupBy) =>
        buildMobileWorkspacePlan({
          t,
          worktrees: planned,
          sortMode: view.sortBy,
          filters,
          search: query,
          groupMode,
          pinnedIds: NO_PINS,
          projectCatalog,
          includeEmptyProjects: false,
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
        return plan(rows, view.groupBy).filter(
          (section) => section.isProjectGroup || section.data.length > 0
        )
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
    }
    const exactQuery = prepareNameSearchQuery(search)
    const exact = homeSections(exactQuery)
    // Typo recovery only once the whole home list, across computers, shows nothing exactly.
    const typoQuery = exact.length === 0 && exactQuery ? withNameSearchTypos(exactQuery) : null
    return typoQuery ? homeSections(typoQuery) : exact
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
      summarizeActiveWorkspaceFilters(view.filters, uniqueRepos, hiddenProjects.isProjectHidden),
    [view.filters, uniqueRepos, hiddenProjects]
  )
  return {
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
