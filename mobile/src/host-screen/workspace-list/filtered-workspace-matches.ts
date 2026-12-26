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
        ids.add(`project:${hostId}|${section.key}`)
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

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const id of a) {
    if (!b.has(id)) {
      return false
    }
  }
  return true
}

export type SearchFilterChange = {
  ids: ReadonlySet<string>
  filters: Partial<FilterState>
}

export function filteredWorkspaceMatches(
  view: MobileViewState,
  search: (filters: FilterState) => Section[],
  catalog: SearchRepoCatalog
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
  const searchIds = (next: FilterState) => matchIds(search(next), repos, catalog.ready)
  const matches = searchIds(relaxed)
  if (matches.size === 0) {
    return null
  }
  // Only when asked to show matches: keep every filter that still lets the same hits through.
  function filtersToClear(): Partial<FilterState> {
    if (keys.length === 1) {
      return patch
    }
    let next = relaxed
    for (const key of keys) {
      const candidate = { ...next, [key]: filters[key] }
      if (sameIds(matches, searchIds(candidate))) {
        next = candidate
      }
    }
    return changedWorkspaceRowFilters(filters, next)
  }
  return {
    count: matches.size,
    prepare: (): SearchFilterChange => ({ ids: matches, filters: filtersToClear() }),
    isCurrent: (change: SearchFilterChange) =>
      change.ids === matches ||
      (sameIds(matches, change.ids) &&
        JSON.stringify(change.filters) === JSON.stringify(filtersToClear()))
  }
}
