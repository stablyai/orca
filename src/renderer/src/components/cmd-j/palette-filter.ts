import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { indexExecutionHostsById } from '../../../../shared/execution-host/managed-topod-execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import type { SidebarHostOption } from '../sidebar/worktree-list/controls/sidebar-host-options'
import { getVisibleWorkspaceHostIdSet } from '../sidebar/worktree-list/listing/visible-worktree-host-scope'
import {
  resolveWorktreeFilterHostId,
  type PaletteFilterModel,
  type PaletteSettingsFilterIndex
} from './palette-filter-options'

export type PaletteFilterField = 'host' | 'repository'

/** Sorted arrays keep identity and serialized memo dependencies stable across renders. */
export type PaletteFilterState = {
  hostIds: readonly string[]
  repoIds: readonly string[]
}

export const EMPTY_PALETTE_FILTER: PaletteFilterState = { hostIds: [], repoIds: [] }

export type PaletteFilterSelection =
  | PaletteFilterState
  | { hostId: ExecutionHostId }
  | { sidebar: PaletteFilterState }

export function resolvePaletteFilterSelection(
  selection: PaletteFilterSelection,
  hostOptions: readonly Pick<SidebarHostOption, 'id' | 'mergedIntoHostId'>[],
  pickerHosts: readonly Pick<PaletteFilterModel['hosts'][number], 'id'>[]
): PaletteFilterState | ExecutionHostId {
  if ('hostIds' in selection) {
    return selection
  }
  if (pickerHosts.length <= 1) {
    return EMPTY_PALETTE_FILTER
  }
  if ('sidebar' in selection) {
    return selection.sidebar
  }
  const row = indexExecutionHostsById(hostOptions).get(selection.hostId)
  return row && pickerHosts.some((host) => host.id === row.id) ? row.id : EMPTY_PALETTE_FILTER
}

export function paletteFilterForResolvedSelection(
  selection: PaletteFilterState | ExecutionHostId
): PaletteFilterState {
  return typeof selection === 'string' ? { hostIds: [selection], repoIds: [] } : selection
}

export function isPaletteFilterActive(filter: PaletteFilterState): boolean {
  return filter.hostIds.length > 0 || filter.repoIds.length > 0
}

export function getPaletteFilterSelectionCount(filter: PaletteFilterState): number {
  return filter.hostIds.length + filter.repoIds.length
}

function toggleValue(values: readonly string[], id: string): readonly string[] {
  if (values.includes(id)) {
    return values.filter((value) => value !== id)
  }
  return [...values, id].sort()
}

export function togglePaletteFilterValue(
  filter: PaletteFilterState,
  field: PaletteFilterField,
  id: string
): PaletteFilterState {
  return field === 'host'
    ? { ...filter, hostIds: toggleValue(filter.hostIds, id) }
    : { ...filter, repoIds: toggleValue(filter.repoIds, id) }
}

function addValues(values: readonly string[], ids: readonly string[]): readonly string[] {
  if (ids.length === 0) {
    return values
  }
  const merged = new Set(values)
  const sizeBefore = merged.size
  for (const id of ids) {
    merged.add(id)
  }
  // Why: same reference when nothing was added keeps search memos stable.
  if (merged.size === sizeBefore) {
    return values
  }
  return [...merged].sort()
}

export function addPaletteFilterValues(
  filter: PaletteFilterState,
  field: PaletteFilterField,
  ids: readonly string[]
): PaletteFilterState {
  const values = field === 'host' ? filter.hostIds : filter.repoIds
  const nextValues = addValues(values, ids)
  if (nextValues === values) {
    return filter
  }
  return field === 'host' ? { ...filter, hostIds: nextValues } : { ...filter, repoIds: nextValues }
}

export function clearPaletteFilterField(
  filter: PaletteFilterState,
  field: PaletteFilterField
): PaletteFilterState {
  if ((field === 'host' ? filter.hostIds : filter.repoIds).length === 0) {
    return filter
  }
  return field === 'host' ? { ...filter, hostIds: [] } : { ...filter, repoIds: [] }
}

type SidebarScopeForPaletteFilter = Parameters<typeof getVisibleWorkspaceHostIdSet>[0] & {
  filterRepoIds: readonly string[]
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
}

export function buildPaletteFilterFromSidebarScope(
  scope: SidebarScopeForPaletteFilter
): PaletteFilterState {
  const visibleHostIds = getVisibleWorkspaceHostIdSet(scope)
  const hostIds = visibleHostIds ? sortedUnique(visibleHostIds) : []
  const repoIds = sortedUnique(scope.filterRepoIds)

  if (hostIds.length === 0 && repoIds.length === 0) {
    return EMPTY_PALETTE_FILTER
  }
  return { hostIds, repoIds }
}

export type PaletteFilterPredicate = {
  matchesWorktree: (worktree: Pick<Worktree, 'repoId' | 'hostId'>) => boolean
  /** Keyed on the row, not a repo: one project row can span repos on several hosts. */
  matchesProjectRowKey: (rowKey: string) => boolean
  /** Project-group rows carry their own host stamp and belong to no single repo. */
  matchesGroupHostId: (hostId: ExecutionHostId) => boolean
}

/** Selected host ids plus their merged-host aliases, sorted so callers can key memos on them. */
export function expandPaletteFilterHostIds(
  hostIds: readonly string[],
  equivalentHostIdsById: PaletteFilterModel['equivalentHostIdsById']
): string[] {
  return sortedUnique(
    hostIds.flatMap((hostId) => [hostId, ...(equivalentHostIdsById?.get(hostId) ?? [])])
  )
}

/** `selectedHostIds` must already include merged-host aliases. */
function buildRepoIdMatcher(
  selectedHostIds: ReadonlySet<string> | null,
  selectedRepoIds: ReadonlySet<string> | null,
  { hostIdsByRepoId, defaultHostId }: Pick<PaletteFilterModel, 'hostIdsByRepoId' | 'defaultHostId'>
): (repoId: string) => boolean {
  return (repoId) => {
    if (selectedRepoIds && !selectedRepoIds.has(repoId)) {
      return false
    }
    if (!selectedHostIds) {
      return true
    }
    const repoHostIds = hostIdsByRepoId.get(repoId)
    if (!repoHostIds) {
      return selectedHostIds.has(defaultHostId)
    }
    for (const hostId of repoHostIds) {
      if (selectedHostIds.has(hostId)) {
        return true
      }
    }
    return false
  }
}

/** Return null for inactive filtering so callers can skip per-row predicate calls. */
export function buildPaletteFilterPredicate(
  filter: PaletteFilterState,
  model: PaletteFilterModel
): PaletteFilterPredicate | null {
  if (!isPaletteFilterActive(filter)) {
    return null
  }

  // Why expand: a merged host row matches workspaces owned by either of its ids.
  const selectedHostIds =
    filter.hostIds.length > 0
      ? new Set(expandPaletteFilterHostIds(filter.hostIds, model.equivalentHostIdsById))
      : null
  const selectedRepoIds = filter.repoIds.length > 0 ? new Set(filter.repoIds) : null
  const matchesRepoId = buildRepoIdMatcher(selectedHostIds, selectedRepoIds, model)

  return {
    matchesProjectRowKey: (rowKey) => {
      const rowRepoIds = model.repoIdsByProjectKey.get(rowKey) ?? []
      return rowRepoIds.some(matchesRepoId)
    },
    matchesWorktree: (worktree) => {
      if (selectedRepoIds && !selectedRepoIds.has(worktree.repoId)) {
        return false
      }
      if (!selectedHostIds) {
        return true
      }
      // A worktree’s host stamp overrides its repo; runtime-owned workspaces can live elsewhere.
      return selectedHostIds.has(
        resolveWorktreeFilterHostId(worktree, model.repoById, model.defaultHostId)
      )
    },
    // Group headers belong to no repository; only host-only filters may retain them.
    matchesGroupHostId: (hostId) =>
      selectedRepoIds === null && (!selectedHostIds || selectedHostIds.has(hostId))
  }
}

/** A per-project Settings page matches when any host setup of its project does; null when inactive.
 *  `filter.hostIds` must already include merged-host aliases (see expandPaletteFilterHostIds). */
export function buildPaletteSettingsFilterPredicate(
  filter: PaletteFilterState,
  index: PaletteSettingsFilterIndex
): ((representativeRepoId: string) => boolean) | null {
  if (!isPaletteFilterActive(filter)) {
    return null
  }
  const matchesRepoId = buildRepoIdMatcher(
    filter.hostIds.length > 0 ? new Set(filter.hostIds) : null,
    filter.repoIds.length > 0 ? new Set(filter.repoIds) : null,
    index
  )
  return (representativeRepoId) =>
    (index.projectRepoIdsByRepoId.get(representativeRepoId) ?? [representativeRepoId]).some(
      matchesRepoId
    )
}

/** Project Settings rows follow the chip like their project's setups; global Settings stay searchable. */
export function filterPaletteSettingsResults<T extends { sectionId: string }>(
  results: readonly T[],
  matchesProjectSettingsRepoId: ((representativeRepoId: string) => boolean) | null
): readonly T[] {
  if (!matchesProjectSettingsRepoId) {
    return results
  }
  return results.filter(
    (result) =>
      !result.sectionId.startsWith('repo-') ||
      matchesProjectSettingsRepoId(result.sectionId.slice('repo-'.length))
  )
}
