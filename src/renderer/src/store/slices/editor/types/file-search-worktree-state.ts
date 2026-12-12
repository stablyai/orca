import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import type { FileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'

export type FileSearchError =
  | string
  | { kind: 'deadline' | 'input-limit' | 'unavailable'; message: string }

/** The query and options that produced `results`. */
export type FileSearchResultsQuery = {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegex: boolean
}

export type FileSearchWorktreeState = {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegex: boolean
  includePattern: string
  excludePattern: string
  results: SearchResult | null
  resultOwner: FileSearchResultOwner | null
  resultsQuery?: FileSearchResultsQuery | null
  error?: FileSearchError | null
  loading: boolean
  collapsedFiles: Set<string>
  replaceVisible?: boolean
  replaceText?: string
  preserveCase?: boolean
  seedRequestId?: number
  /** A query seed replaces the field's draft; a filters seed reruns the draft with new include/exclude. */
  seedKind?: 'query' | 'filters'
  focusRequestId?: number
  clearDraftRequestId?: number
  /** In memory: the Files query is non-empty, so search results cover the tree. */
  active?: boolean
  /** In memory: identifies the field that set `active`, so only its own draft can be restored. */
  draftToken?: number
  /** In memory: advances on every seed and is never reused, so a scan admitted before it never publishes. */
  searchRevision?: number
}
