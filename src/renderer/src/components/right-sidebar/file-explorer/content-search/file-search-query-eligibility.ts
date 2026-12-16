import { translate } from '@/i18n/i18n'
import type { RuntimeFileSearchRejectedField } from '@/runtime/files/search/runtime-file-search-bounds'
import type { FileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import type {
  FileSearchError,
  FileSearchResultsQuery
} from '@/store/slices/editor/types/file-search-worktree-state'

export const TEXT_SEARCH_MIN_QUERY_LENGTH = 2

/** One-character text scans of a large repo cost the most and fill the result cap with noise. */
export function isTextSearchQuery(query: string): boolean {
  return query.trim().length >= TEXT_SEARCH_MIN_QUERY_LENGTH
}

export type UpdateSearchState = (updates: {
  query?: string
  error?: FileSearchError | null
  loading?: boolean
  results?: SearchResult | null
  resultOwner?: FileSearchResultOwner | null
  resultsQuery?: FileSearchResultsQuery | null
}) => void

export function getTextSearchTooLongMessage(field: RuntimeFileSearchRejectedField): string {
  switch (field) {
    case 'includePattern':
      return translate('fileSearch.includePatternTooLong', 'Include pattern is too long')
    case 'excludePattern':
      return translate('fileSearch.excludePatternTooLong', 'Exclude pattern is too long')
    case 'query':
      return translate('fileSearch.textTooLong', 'Search text is too long')
  }
}

/** Records why a query cannot run and settles it; true when the caller must stop. */
export function settleUnsearchableQuery({
  query,
  rejectedField,
  worktreePath,
  activeWorktreeId,
  ownerIsTwin,
  allowShortQuery,
  updateActiveSearchState,
  settle
}: {
  query: string
  rejectedField: RuntimeFileSearchRejectedField | null
  worktreePath: string | null
  activeWorktreeId: string | null
  ownerIsTwin: boolean
  allowShortQuery: boolean | undefined
  updateActiveSearchState: UpdateSearchState
  settle: () => void
}): boolean {
  if (rejectedField) {
    // Why: an oversized input was never searched, so it must not read as a complete miss.
    updateActiveSearchState({
      query,
      error: { kind: 'input-limit', message: getTextSearchTooLongMessage(rejectedField) },
      results: null,
      resultOwner: null,
      resultsQuery: null,
      loading: false
    })
    settle()
    return true
  }
  // Why: a skipped scan settles with its reason, so the field neither spins nor claims "No results".
  if (!worktreePath || !activeWorktreeId || ownerIsTwin) {
    updateActiveSearchState({
      query,
      error: {
        kind: 'unavailable',
        message: translate('fileSearch.unavailable', 'Not available here')
      },
      results: null,
      resultOwner: null,
      resultsQuery: null,
      loading: false
    })
    settle()
    return true
  }
  if (allowShortQuery ? !query.trim() : !isTextSearchQuery(query)) {
    updateActiveSearchState({
      query,
      error: null,
      results: null,
      resultOwner: null,
      resultsQuery: null,
      loading: false
    })
    settle()
    return true
  }
  return false
}
