import { groupedBy } from '../../../../src/shared/collections/grouped-by'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '../../../../src/shared/repository/repo-host-identity'
import { composeWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import {
  changedWorkspaceRowFilters,
  NO_WORKSPACE_ROW_FILTERS,
  WORKSPACE_ROW_FILTER_KEYS
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { HiddenProjects } from '../../../../src/shared/project/catalog/hidden-projects'
import type { SearchRepoCatalog } from '../catalog/use-host-repo-metadata'
import type { HostRepoCatalogRow } from '../host-screen-reply-schema'
import type { FilterState, Section } from '../../worktree/workspace-list/workspace-list-types'
import {
  rowFiltersForView,
  type MobileViewState
} from '../../worktree/workspace-list/workspace-view-settings'

type Project = { repoId: string; hostId: ExecutionHostId }
type Matches = Map<string, Project | null>

function matchIds(
  sections: Section[],
  repos: ReadonlyMap<string, readonly HostRepoCatalogRow[]>,
  catalog: SearchRepoCatalog,
  hiddenProjects: HiddenProjects,
  publishedProjects: ReadonlySet<string> | null
): Matches {
  const hidden = (id: string, hostId: ExecutionHostId) =>
    hiddenProjects.isRowHidden({ repoId: id, hostId }) ||
    repos
      .get(id)
      ?.some((repo) => typeof repo.hiddenAt === 'number' && getRepoExecutionHostId(repo) === hostId)
  // A removal can reach either catalog before worktree.ps. Only promise
  // rows the applicable live catalogs agree on, including the host.
  const registered = (id: string, hostId: ExecutionHostId) => {
    const published = publishedProjects?.has(getRepoHostIdentityForParts(id, hostId))
    if (hostId.startsWith('runtime:') || !catalog.confirmed) {
      return published
    }
    return (
      published !== false && repos.get(id)?.some((repo) => getRepoExecutionHostId(repo) === hostId)
    )
  }
  const ids: Matches = new Map()
  for (const section of sections) {
    // A folder child can leave a nonzero project count behind after its row moves.
    if (section.repo && section.data.length === 0 && (section.count ?? 0) === 0) {
      const hostId = getRepoExecutionHostId(section.repo)
      if (!hidden(section.repo.id, hostId) && registered(section.repo.id, hostId)) {
        // Host headers can disappear when an unrelated row is filtered out.
        ids.set(`project:${hostId}|${section.collapseKey ?? section.key}`, {
          repoId: section.repo.id,
          hostId
        })
      }
    }
    for (const { row } of section.data) {
      // A legacy row's local display fallback isn't proof that this host owns it.
      const copies = repos.get(row.repoId)
      const hostId =
        normalizeExecutionHostId(row.hostId) ??
        (catalog.ready && copies?.length === 1 ? getRepoExecutionHostId(copies[0]) : null)
      if (!hostId || hidden(row.repoId, hostId)) {
        continue
      }
      const folder = row.workspaceKind === 'folder-workspace'
      if (!folder && !registered(row.repoId, hostId)) {
        continue
      }
      ids.set(
        composeWorktreeHostIdentity(hostId, row.worktreeId),
        folder ? null : { repoId: row.repoId, hostId }
      )
    }
  }
  return ids
}

function includesAll(ids: Matches, required: Matches | ReadonlySet<string>): boolean {
  for (const id of required.keys()) {
    if (!ids.has(id)) {
      return false
    }
  }
  return true
}

type SearchPlan = { ids: Matches; filters: Partial<FilterState> }
export type SearchFilterChange = {
  ids: ReadonlySet<string>
  projects: Project[]
  filters: Partial<FilterState>
}

type SearchIds = (filters: FilterState, visible?: Set<string>) => Matches

function matchingProjects(matches: Matches) {
  const projects = new Map<string, Project>()
  for (const project of matches.values()) {
    if (project) {
      projects.set(getRepoHostIdentityForParts(project.repoId, project.hostId), project)
    }
  }
  return projects
}

// Revealing a workspace can displace another host's only project and hide both host headings.
function hostHeadingChange(
  filters: FilterState,
  relaxed: FilterState,
  keys: readonly (keyof FilterState)[],
  searchIds: SearchIds
): SearchPlan {
  const rows = new Set<string>()
  const all = searchIds(relaxed, rows)
  // Each active filter has one bit. Keep one filter at a time to see which rows need it cleared.
  const full = (1 << keys.length) - 1
  const trials = new Map([[full, all]])
  const visible = keys.map((key, index) => {
    const kept = new Set<string>()
    trials.set(full ^ (1 << index), searchIds({ ...relaxed, [key]: filters[key] }, kept))
    return kept
  })
  let required = 0
  const needs = new Set<number>()
  for (const id of rows) {
    let mask = 0
    for (const [index, kept] of visible.entries()) {
      if (!kept.has(id)) {
        mask |= 1 << index
      }
    }
    if (all.has(id)) {
      required |= mask
    } else {
      needs.add(mask)
    }
  }
  // Empty projects can return without any workspace changing visibility.
  const project = keys.indexOf('filterRepoIds')
  if (project !== -1) {
    needs.add(1 << project)
  }
  // Several workspaces can match a heading together even if none match with all filters off.
  const plans = new Set([required])
  for (const need of needs) {
    for (const plan of plans) {
      plans.add(plan | need)
    }
  }
  let best = { ids: all, filters: changedWorkspaceRowFilters(filters, relaxed) }
  for (const plan of plans) {
    if (!plan || plan === full) {
      continue
    }
    const patch: Partial<FilterState> = {}
    for (const [index, key] of keys.entries()) {
      if (plan & (1 << index)) {
        Object.assign(patch, { [key]: relaxed[key] })
      }
    }
    const ids = trials.get(plan) ?? searchIds({ ...filters, ...patch })
    const smaller = Object.keys(patch).length < Object.keys(best.filters).length
    if (
      includesAll(ids, all) &&
      (ids.size > best.ids.size || (ids.size === best.ids.size && smaller))
    ) {
      best = { ids, filters: patch }
    }
  }
  return best
}

export function filteredWorkspaceMatches(
  view: MobileViewState,
  search: (filters: FilterState, visible?: Set<string>) => Section[],
  catalog: SearchRepoCatalog,
  hiddenProjects: HiddenProjects,
  publishedProjects: ReadonlySet<string> | null,
  hasGroupedCopies = false,
  searchesHost = false
) {
  const filters = rowFiltersForView(view)
  // Search stays on the chosen computers. Older hosts enforce their own other-device policy.
  const relaxed = {
    ...NO_WORKSPACE_ROW_FILTERS,
    visibleHostIds: filters.visibleHostIds,
    alwaysShowDefaultBranchWorkspace: filters.alwaysShowDefaultBranchWorkspace,
    hideWorkspacesFromOtherDevices:
      view.sharesOtherClientFilter === true ? false : filters.hideWorkspacesFromOtherDevices
  }
  const patch = changedWorkspaceRowFilters(filters, relaxed)
  const keys = WORKSPACE_ROW_FILTER_KEYS.filter((key) => key in patch)
  if (keys.length === 0) {
    return null
  }
  // A hidden project can still have a child nested under a visible folder. Always use the
  // list's markers, and only supplement them with a confirmed repo.list.
  const repos = groupedBy(catalog.confirmed ? catalog.repos : [], (repo) => repo.id)
  const searchIds: SearchIds = (next, visible) =>
    matchIds(search(next, visible), repos, catalog, hiddenProjects, publishedProjects)
  const shared = hasGroupedCopies && keys.length > 1
  const heading =
    shared && searchesHost ? hostHeadingChange(filters, relaxed, keys, searchIds) : null
  const all = heading?.ids ?? searchIds(relaxed)
  // A workspace can displace a matching project under the same section key.
  const canDisplace = shared && filters.filterRepoIds.length > 0
  function narrowChange(): SearchPlan {
    if (!all.size) {
      return { ids: searchIds({ ...filters, filterRepoIds: [] }), filters: { filterRepoIds: [] } }
    }
    let next = relaxed
    let ids = all
    for (const key of keys) {
      const candidate = { ...next, [key]: filters[key] }
      const found = searchIds(candidate)
      if ((canDisplace || found.size === ids.size) && includesAll(found, ids)) {
        next = candidate
        ids = found
      }
    }
    return { ids, filters: changedWorkspaceRowFilters(filters, next) }
  }
  // Only plan before Show when keeping a filter can add projects to the displayed count.
  const planned = heading ?? (canDisplace ? narrowChange() : null)
  const matches = planned?.ids ?? all
  if (!matches.size) {
    return null
  }
  let prepared: SearchFilterChange | undefined
  function prepare(): SearchFilterChange {
    prepared ??= {
      ids: new Set(matches.keys()),
      projects: [...matchingProjects(matches).values()],
      filters: planned?.filters ?? (keys.length === 1 ? patch : narrowChange().filters)
    }
    // Each sheet has its own identity, even when a cancelled offer is reopened.
    return { ...prepared }
  }
  return {
    count: matches.size,
    prepare,
    isCurrent: (change: SearchFilterChange) => {
      if (change.ids === prepared?.ids) {
        return true
      }
      if (matches.size !== change.ids.size || !includesAll(matches, change.ids)) {
        return false
      }
      const projects = matchingProjects(matches)
      return (
        projects.size === change.projects.length &&
        change.projects.every(({ repoId, hostId }) =>
          projects.has(getRepoHostIdentityForParts(repoId, hostId))
        ) &&
        JSON.stringify(change.filters) === JSON.stringify(prepare().filters)
      )
    }
  }
}
