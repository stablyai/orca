import { basename } from '@/lib/path'
import type { GitBranchChangeEntry } from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import { isClipboardTextByteLengthOverLimit } from '../../../../../../shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../../shared/quick-open/quick-open-path-search'
import {
  buildSourceControlTree,
  compactSourceControlTree,
  flattenSourceControlTree
} from '../../../../../../shared/source-control/listing/source-control-tree'
import {
  isGitStatusEntry,
  type CombinedDiffBranchTreeArea,
  type CombinedDiffFileTreeEntry,
  type CombinedDiffFileTreeMode
} from '../resolve-changes/combined-diff-section-identity'

export const NO_EXTENSION_KEY = '(no extension)'
const COMBINED_DIFF_FILE_TREE_QUERY_MAX_BYTES = 2 * 1024
const SEARCH_WORD_SEPARATOR = /\s+/

function toSearchWords(query: string): readonly ComposedSearchQuery[] {
  const trimmed = query.trim()
  if (trimmed.length === 0) {
    return []
  }
  return [...new Set(foldSearchText(trimmed).split(SEARCH_WORD_SEPARATOR))].map(
    toComposedSearchQuery
  )
}

function isCombinedDiffFileTreeQueryTooLarge(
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
  return foldSearchText(
    [entry.path, entry.oldPath ?? '', entry.status, isGitStatusEntry(entry) ? entry.area : ''].join(
      ' '
    )
  )
}

/** Exclude volatile viewed flags from structural filtering so section loads cannot rebuild the path tree. */
export function getCombinedDiffFileTreeEntriesMatchingStaticFilters({
  entries,
  query,
  excludedExtensions
}: {
  entries: readonly CombinedDiffFileTreeEntry[]
  query: string
  excludedExtensions: ReadonlySet<string>
}): readonly CombinedDiffFileTreeEntry[] {
  if (isCombinedDiffFileTreeQueryTooLarge(query)) {
    return []
  }
  const searchWords = toSearchWords(query)
  const hasQuery = searchWords.length > 0
  if (!hasQuery && excludedExtensions.size === 0) {
    return entries
  }
  return entries.filter((entry) => {
    if (excludedExtensions.size > 0 && excludedExtensions.has(getEntryExtension(entry))) {
      return false
    }
    if (!hasQuery) {
      return true
    }
    const searchText = getEntrySearchText(entry)
    return searchWords.every((word) => includesComposedSearchText(searchText, word))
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
