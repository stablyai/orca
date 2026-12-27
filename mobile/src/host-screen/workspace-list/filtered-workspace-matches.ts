import { groupedBy } from '../../../../src/shared/collections/grouped-by'
import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import {
  changedWorkspaceRowFilters,
  NO_WORKSPACE_ROW_FILTERS,
  WORKSPACE_ROW_FILTER_KEYS
} from '../../../../src/shared/workspace-view/workspace-row-filters'
import type { SearchRepoCatalog } from '../catalog/use-host-repo-metadata'
import type { HostRepoCatalogRow } from '../host-screen-reply-schema'
import type { FilterState, Section } from '../../worktree/workspace-list/workspace-list-types'
import {
  rowFiltersForView,
  type MobileViewState
} from '../../worktree/workspace-list/workspace-view-settings'

function matchIds(
  sections: Section[],
  repos: ReadonlyMap<string, readonly HostRepoCatalogRow[]>,
  ready: boolean
): Set<string> {
  const hidden = (id: string, hostId: ExecutionHostId) =>
    repos
      .get(id)
      ?.some((repo) => typeof repo.hiddenAt === 'number' && getRepoExecutionHostId(repo) === hostId)
  const ids = new Set<string>()
  for (const section of sections) {
    // A folder child can leave a nonzero project count behind after its row moves.
    if (section.repo && section.data.length === 0 && (section.count ?? 0) === 0) {
      const hostId = getRepoExecutionHostId(section.repo)
      if (!hidden(section.repo.id, hostId)) {
        // Host headers can disappear when an unrelated row is filtered out.
        ids.add(`project:${hostId}|${section.collapseKey ?? section.key}`)
      }
    }
    for (const { row } of section.data) {
      // A legacy row's local display fallback isn't proof that this host owns it.
      const copies = repos.get(row.repoId)
      const hostId =
        normalizeExecutionHostId(row.hostId) ??
        (ready && copies?.length === 1 ? getRepoExecutionHostId(copies[0]) : null)
      if (hostId && !hidden(row.repoId, hostId)) {
        ids.add(composeWorktreeHostIdentity(hostId, row.worktreeId))
      }
    }
  }
  return ids
}

function includesAll(ids: ReadonlySet<string>, required: ReadonlySet<string>): boolean {
  for (const id of required) {
    if (!ids.has(id)) {
      return false
    }
  }
  return true
}

export type SearchFilterChange = {
  ids: ReadonlySet<string>
  filters: Partial<FilterState>
}

type SearchIds = (filters: FilterState, visible?: Set<string>) => Set<string>

// Revealing a workspace can displace another host's only project and hide both host headings.
function hostHeadingChange(
  filters: FilterState,
  relaxed: FilterState,
  keys: readonly (keyof FilterState)[],
  searchIds: SearchIds
): SearchFilterChange {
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
  const repos = groupedBy(catalog.repos, (repo) => repo.id)
  const searchIds: SearchIds = (next, visible) =>
    matchIds(search(next, visible), repos, catalog.ready)
  const shared = hasGroupedCopies && keys.length > 1
  const heading =
    shared && searchesHost ? hostHeadingChange(filters, relaxed, keys, searchIds) : null
  const all = heading?.ids ?? searchIds(relaxed)
  // A workspace can displace a matching project under the same section key.
  const canDisplace = shared && filters.filterRepoIds.length > 0
  function narrowChange(): SearchFilterChange {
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
  const filtersToClear = () =>
    planned?.filters ?? (keys.length === 1 ? patch : narrowChange().filters)
  return {
    count: matches.size,
    prepare: (): SearchFilterChange => ({ ids: matches, filters: filtersToClear() }),
    isCurrent: (change: SearchFilterChange) =>
      change.ids === matches ||
      (matches.size === change.ids.size &&
        includesAll(matches, change.ids) &&
        JSON.stringify(change.filters) === JSON.stringify(filtersToClear()))
  }
}
