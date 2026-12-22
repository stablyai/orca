import {
  matchesSourceControlFileFilter,
  type SourceControlFileFilterState,
  type SourceControlPathEntry
} from '../../../../../../shared/source-control/listing/source-control-file-filter'

export {
  SOURCE_CONTROL_FILE_FILTER_QUERY_MAX_BYTES,
  createSourceControlFileFilterState,
  createSourceControlFileFilterState as getSourceControlFileFilterState,
  filterSourceControlPathEntries,
  isSourceControlFileFilterQueryTooLarge,
  matchesSourceControlFileFilter,
  normalizeSourceControlFilterPath,
  splitSourceControlFilterPatterns,
  type SourceControlFileFilterInput,
  type SourceControlFileFilterMode,
  type SourceControlFileFilterState,
  type SourceControlPathEntry
} from '../../../../../../shared/source-control/listing/source-control-file-filter'

export type SourceControlScopedFilterCounts = {
  totalScopedFileCount: number
  visibleScopedFileCount: number
  hiddenScopedFileCount: number
}

/** Counts unique changed paths in the active change scope before and after filtering. */
export function summarizeFilteredSourceControlScope({
  changeScopeKind,
  entries,
  branchEntries,
  filteredBranchCount,
  filter
}: {
  changeScopeKind: 'all' | 'uncommitted' | 'commit'
  entries: readonly SourceControlPathEntry[]
  branchEntries: readonly SourceControlPathEntry[]
  filteredBranchCount: number
  filter: SourceControlFileFilterState
}): SourceControlScopedFilterCounts {
  if (changeScopeKind === 'commit') {
    const total = branchEntries.length
    return {
      totalScopedFileCount: total,
      visibleScopedFileCount: filteredBranchCount,
      hiddenScopedFileCount: Math.max(0, total - filteredBranchCount)
    }
  }
  const totalPaths = new Set<string>()
  for (const entry of entries) {
    totalPaths.add(entry.path)
  }
  if (changeScopeKind === 'all') {
    for (const entry of branchEntries) {
      totalPaths.add(entry.path)
    }
  }
  if (!filter.isActive && !filter.tooLarge) {
    return {
      totalScopedFileCount: totalPaths.size,
      visibleScopedFileCount: totalPaths.size,
      hiddenScopedFileCount: 0
    }
  }
  let visible = 0
  for (const path of totalPaths) {
    if (matchesSourceControlFileFilter(path, filter)) {
      visible += 1
    }
  }
  return {
    totalScopedFileCount: totalPaths.size,
    visibleScopedFileCount: visible,
    hiddenScopedFileCount: Math.max(0, totalPaths.size - visible)
  }
}
