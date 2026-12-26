import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import {
  resolveWorktreeFilterHostId,
  resolveWorktreeFilterRepoKey,
  type PaletteFilterWorktree,
  type PaletteFilterModel,
  type PaletteSettingsFilterIndex
} from './palette-filter-options'

export type PaletteFilterField = 'host' | 'repository'

/** Sorted arrays keep identity and serialized memo dependencies stable across renders. */
export type PaletteFilterState = {
  hostIds: readonly string[]
  repoKeys: readonly string[]
}

export const EMPTY_PALETTE_FILTER: PaletteFilterState = { hostIds: [], repoKeys: [] }

export function isPaletteFilterActive(filter: PaletteFilterState): boolean {
  return filter.hostIds.length > 0 || filter.repoKeys.length > 0
}

export function getPaletteFilterSelectionCount(filter: PaletteFilterState): number {
  return filter.hostIds.length + filter.repoKeys.length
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
    : { ...filter, repoKeys: toggleValue(filter.repoKeys, id) }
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
  const values = field === 'host' ? filter.hostIds : filter.repoKeys
  const nextValues = addValues(values, ids)
  if (nextValues === values) {
    return filter
  }
  return field === 'host' ? { ...filter, hostIds: nextValues } : { ...filter, repoKeys: nextValues }
}

export function clearPaletteFilterField(
  filter: PaletteFilterState,
  field: PaletteFilterField
): PaletteFilterState {
  if ((field === 'host' ? filter.hostIds : filter.repoKeys).length === 0) {
    return filter
  }
  return field === 'host' ? { ...filter, hostIds: [] } : { ...filter, repoKeys: [] }
}

function sortedUnique(values: Iterable<string>): string[] {
  return [...new Set(values)].sort()
}

export type PaletteFilterPredicate = {
  matchesWorktree: (worktree: PaletteFilterWorktree) => boolean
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
function buildRepoKeyMatcher(
  selectedHostIds: ReadonlySet<string> | null,
  selectedRepoKeys: ReadonlySet<string> | null
): (repoKey: string) => boolean {
  return (repoKey) =>
    (!selectedRepoKeys || selectedRepoKeys.has(repoKey)) &&
    (!selectedHostIds || selectedHostIds.has(repoKey.split('\0', 1)[0]))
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
  const selectedRepoKeys = filter.repoKeys.length > 0 ? new Set(filter.repoKeys) : null
  const matchesRepoKey = buildRepoKeyMatcher(selectedHostIds, selectedRepoKeys)

  return {
    matchesProjectRowKey: (rowKey) => {
      const rowRepoKeys = model.repoKeysByProjectKey.get(rowKey) ?? []
      return rowRepoKeys.some(matchesRepoKey)
    },
    matchesWorktree: (worktree) => {
      const hostId = resolveWorktreeFilterHostId(worktree, model)
      return (
        (!selectedHostIds || selectedHostIds.has(hostId)) &&
        (!selectedRepoKeys ||
          selectedRepoKeys.has(
            resolveWorktreeFilterRepoKey(worktree, hostId, model.hostIdsByRepoId)
          ))
      )
    },
    // Group headers belong to no repository; only host-only filters may retain them.
    matchesGroupHostId: (hostId) =>
      selectedRepoKeys === null && (!selectedHostIds || selectedHostIds.has(hostId))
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
  const matchesRepoKey = buildRepoKeyMatcher(
    filter.hostIds.length > 0 ? new Set(filter.hostIds) : null,
    filter.repoKeys.length > 0 ? new Set(filter.repoKeys) : null
  )
  return (representativeRepoId) => {
    const projectRepoKeys = index.projectRepoKeysByRepoId.get(representativeRepoId)
    if (projectRepoKeys) {
      return projectRepoKeys.some(matchesRepoKey)
    }
    const hosts = index.hostIdsByRepoId.get(representativeRepoId) ?? [index.defaultHostId]
    return [...hosts].some((host) =>
      matchesRepoKey(getRepoHostIdentityForParts(representativeRepoId, host))
    )
  }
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
