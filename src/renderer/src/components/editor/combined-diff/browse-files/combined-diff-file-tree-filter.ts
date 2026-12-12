import { basename } from '@/lib/path'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../../shared/clipboard/clipboard-text'
import { isHideableTestPath } from '../../../../../../shared/git/status/hideable-test-path'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../../shared/quick-open/quick-open-path-search'
import {
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree
} from '../../../../../../shared/source-control/listing/source-control-tree'
import {
  getCombinedDiffFileTreeSectionKey,
  isGitStatusEntry,
  type CombinedDiffBranchTreeArea,
  type CombinedDiffFileTreeEntry,
  type CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'

export const NO_EXTENSION_KEY = '(no extension)'
export const COMBINED_DIFF_FILE_TREE_QUERY_MAX_BYTES = 2 * 1024

export function isCombinedDiffFileTreeQueryTooLarge(
  query: string,
  maxBytes = COMBINED_DIFF_FILE_TREE_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function isCombinedDiffSectionViewed(
  section: Pick<DiffSection, 'loading' | 'loadOnDemand'>
): boolean {
  return !section.loading && section.loadOnDemand !== true
}
export function getEntryExtension(entry: CombinedDiffFileTreeEntry): string {
  const name = basename(entry.path)
  const index = name.lastIndexOf('.')
  if (index <= 0 || index === name.length - 1) {
    return NO_EXTENSION_KEY
  }
  return name.slice(index).toLowerCase()
}

function getEntrySearchText(entry: CombinedDiffFileTreeEntry): string {
  return [entry.path, entry.oldPath ?? '', entry.status, isGitStatusEntry(entry) ? entry.area : '']
    .join(' ')
    .toLowerCase()
}

/** Exclude volatile viewed flags from structural filtering so section loads cannot rebuild the path tree. */
export function getCombinedDiffFileTreeEntriesMatchingStaticFilters({
  entries,
  query,
  excludedExtensions,
  hideTestFiles = false
}: {
  entries: readonly CombinedDiffFileTreeEntry[]
  query: string
  excludedExtensions: ReadonlySet<string>
  hideTestFiles?: boolean
}): readonly CombinedDiffFileTreeEntry[] {
  if (isCombinedDiffFileTreeQueryTooLarge(query)) {
    return []
  }
  const composedQuery = toComposedSearchQuery(query.trim())
  const hasQuery = composedQuery.lower.length > 0
  if (!hasQuery && excludedExtensions.size === 0 && !hideTestFiles) {
    return entries
  }
  return entries.filter((entry) => {
    if (hideTestFiles && isHideableTestPath(entry.path)) {
      return false
    }
    if (excludedExtensions.size > 0 && excludedExtensions.has(getEntryExtension(entry))) {
      return false
    }
    return !hasQuery || includesComposedSearchText(getEntrySearchText(entry), composedQuery)
  })
}

export function getFilteredCombinedDiffFileTreeEntries({
  entries,
  mode,
  query,
  excludedExtensions,
  includeViewed,
  viewedSectionKeys
}: {
  entries: readonly CombinedDiffFileTreeEntry[]
  mode: CombinedDiffFileTreeMode
  query: string
  excludedExtensions: ReadonlySet<string>
  includeViewed: boolean
  viewedSectionKeys: ReadonlySet<string>
}): CombinedDiffFileTreeEntry[] {
  const staticFilteredEntries = getCombinedDiffFileTreeEntriesMatchingStaticFilters({
    entries,
    query,
    excludedExtensions
  })
  if (includeViewed) {
    return [...staticFilteredEntries]
  }
  return staticFilteredEntries.filter((entry) => {
    if (!includeViewed && viewedSectionKeys.has(getCombinedDiffFileTreeSectionKey(mode, entry))) {
      return false
    }
    return true
  })
}

export function getCombinedDiffBranchEntriesInTreeOrder(
  mode: Extract<CombinedDiffFileTreeMode, 'branch' | 'commit'>,
  entries: readonly GitBranchChangeEntry[]
): GitBranchChangeEntry[] {
  const area: CombinedDiffBranchTreeArea = mode === 'commit' ? 'combined-commit' : 'combined-branch'
  const roots = compactSourceControlTree(buildSourceControlTree(area, [...entries]))
  return flattenSourceControlTree(roots, new Set())
    .filter((node) => node.type === 'file')
    .map((node) => node.entry)
}
