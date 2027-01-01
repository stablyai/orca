import { projectGroupIdFromRepoId } from '#shared/folder-workspaces/folder-workspace-worktree'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  resolveWorktreeFilterHostId,
  type PaletteFilterModel,
  type PaletteProjectCatalog,
  type PaletteSettingsFilterIndex
} from './palette-filter-options'

export type PaletteFilterField = 'host' | 'repository'

/** The palette saves checkout IDs, not the current grouping. No selection is an empty array. */
export type PaletteFilterState = {
  hostIds: readonly string[]
  repoIds: readonly string[]
}

export const EMPTY_PALETTE_FILTER: PaletteFilterState = { hostIds: [], repoIds: [] }

/** null means unrestricted; [] means every selected checkout is hidden. */
export type ResolvedPaletteFilter = {
  hostIds: readonly string[]
  repoIds: readonly string[] | null
}

export function isPaletteFilterActive(filter: ResolvedPaletteFilter): boolean {
  return filter.hostIds.length > 0 || filter.repoIds !== null
}

/** Sorted arrays keep identity and serialized memo dependencies stable across renders. */
export type PaletteFilterSelection = {
  hostIds: readonly string[]
  projectKeys: readonly string[]
}

export const EMPTY_PALETTE_SELECTION: PaletteFilterSelection = { hostIds: [], projectKeys: [] }

export function isPaletteSelectionActive(filter: PaletteFilterSelection): boolean {
  return filter.hostIds.length > 0 || filter.projectKeys.length > 0
}

export function getPaletteFilterSelectionCount(filter: PaletteFilterSelection): number {
  return filter.hostIds.length + filter.projectKeys.length
}

/** Anchor choices to the checkouts the user selected. Section keys can change as Git metadata arrives. */
export function resolvePaletteSelection(saved: PaletteFilterState, catalog: PaletteProjectCatalog) {
  const selected = new Map<string, string[]>()
  const selectedCounts = new Map<string, number>()
  const visible: string[] = []
  for (const id of saved.repoIds) {
    const key = catalog.keyByRepoId.get(id) ?? id
    const ids = selected.get(key) ?? []
    ids.push(id)
    selected.set(key, ids)
    if (catalog.listedIds.has(id) || projectGroupIdFromRepoId(id) !== null) {
      visible.push(id)
      selectedCounts.set(key, (selectedCounts.get(key) ?? 0) + 1)
    } else if (!selectedCounts.has(key)) {
      selectedCounts.set(key, 0)
    }
  }
  const selection: PaletteFilterSelection = {
    hostIds: saved.hostIds,
    projectKeys: [...selected.keys()].sort()
  }
  function change(next: PaletteFilterSelection): PaletteFilterState {
    // A host edit must not silently expand a partial selection after two sections merge.
    const ids = next.projectKeys.flatMap(
      (key) =>
        selected.get(key) ??
        catalog.listedByKey.get(key) ??
        (projectGroupIdFromRepoId(key) !== null ? [key] : [])
    )
    return { hostIds: next.hostIds, repoIds: ids.sort() }
  }
  return { selection, change, selectedCounts, repoIds: saved.repoIds.length ? visible : null }
}

function toggleValue(values: readonly string[], id: string): readonly string[] {
  if (values.includes(id)) {
    return values.filter((value) => value !== id)
  }
  return [...values, id].sort()
}

export function togglePaletteFilterValue(
  filter: PaletteFilterSelection,
  field: PaletteFilterField,
  id: string
): PaletteFilterSelection {
  return field === 'host'
    ? { ...filter, hostIds: toggleValue(filter.hostIds, id) }
    : { ...filter, projectKeys: toggleValue(filter.projectKeys, id) }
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
  filter: PaletteFilterSelection,
  field: PaletteFilterField,
  ids: readonly string[]
): PaletteFilterSelection {
  const values = field === 'host' ? filter.hostIds : filter.projectKeys
  const nextValues = addValues(values, ids)
  if (nextValues === values) {
    return filter
  }
  return field === 'host'
    ? { ...filter, hostIds: nextValues }
    : { ...filter, projectKeys: nextValues }
}

export function clearPaletteFilterField(
  filter: PaletteFilterSelection,
  field: PaletteFilterField
): PaletteFilterSelection {
  if ((field === 'host' ? filter.hostIds : filter.projectKeys).length === 0) {
    return filter
  }
  return field === 'host' ? { ...filter, hostIds: [] } : { ...filter, projectKeys: [] }
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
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
  filter: ResolvedPaletteFilter,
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
  const selectedRepoIds = filter.repoIds ? new Set(filter.repoIds) : null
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
  filter: ResolvedPaletteFilter,
  index: PaletteSettingsFilterIndex
): ((representativeRepoId: string) => boolean) | null {
  if (!isPaletteFilterActive(filter)) {
    return null
  }
  const matchesRepoId = buildRepoIdMatcher(
    filter.hostIds.length > 0 ? new Set(filter.hostIds) : null,
    filter.repoIds ? new Set(filter.repoIds) : null,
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
