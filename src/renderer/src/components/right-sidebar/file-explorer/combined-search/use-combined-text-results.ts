import { useDeferredValue, useMemo } from 'react'
import type { FileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import type { FileSearchWorktreeState } from '@/store/slices/editor/types/file-search-worktree-state'
import { buildSearchRows } from '../content-search/search-rows'
import { isTextSearchQuery } from '../content-search/file-search-query-eligibility'

/** The query may run a text scan: 2+ characters, or the one-character text of an explicit seed. */
export function isEligibleTextQuery(query: string, forcedShortQuery: string | null): boolean {
  return isTextSearchQuery(query) || (forcedShortQuery === query && query.trim().length > 0)
}

/** The text half of the combined search: which stored generation belongs to the live draft, and whether it is pending. */
export function useCombinedTextResults({
  query,
  forcedShortQuery,
  textIntent,
  pendingQuery,
  searchState,
  collapsedFiles,
  isCurrentOwner
}: {
  query: string
  forcedShortQuery: string | null
  /** The user asked for text matches in this draft. */
  textIntent: boolean
  /** The query the runner admitted and has not settled yet. */
  pendingQuery: string | null
  searchState: FileSearchWorktreeState | null | undefined
  collapsedFiles: ReadonlySet<string>
  isCurrentOwner: (owner: FileSearchResultOwner | null | undefined) => boolean
}) {
  const committedQuery = searchState?.query ?? ''
  const storedResults = searchState?.results ?? null
  const storedResultOwner = searchState?.resultOwner ?? null
  // Without intent the text half never ran for this query, so nothing it holds describes it.
  const textQueryActive = textIntent && isEligibleTextQuery(query, forcedShortQuery)
  // Only results committed for the live draft are shown or activated, never a previous query's.
  const resultsAreCurrent =
    textQueryActive && committedQuery === query && isCurrentOwner(storedResultOwner)
  const committedResults = useMemo(
    () => ({
      results: resultsAreCurrent ? storedResults : null,
      owner: resultsAreCurrent ? storedResultOwner : null,
      query: committedQuery
    }),
    [committedQuery, resultsAreCurrent, storedResultOwner, storedResults]
  )
  // Large result sets render at lower priority so the field and name rows stay responsive.
  const deferredResults = useDeferredValue(committedResults)
  // The deferred payload is shown and activated only when it is the live query's own generation.
  const deferredIsLive =
    resultsAreCurrent &&
    deferredResults.query === query &&
    deferredResults.owner === storedResultOwner
  // While the deferred render still holds an older payload, the text half is pending, not a miss.
  const deferredLagging = resultsAreCurrent && deferredResults.results !== storedResults
  const textRows = useMemo(
    () => buildSearchRows(deferredResults.results, collapsedFiles),
    [collapsedFiles, deferredResults.results]
  )
  // Input limits and unavailable routes settle before a transport owner is known.
  const settledError =
    textQueryActive && committedQuery === query ? (searchState?.error ?? null) : null
  const skippedError = typeof settledError === 'object' ? settledError : null
  const textNotice = skippedError?.kind === 'input-limit' ? skippedError.message : null
  const textError =
    !textNotice && (skippedError?.kind === 'unavailable' || isCurrentOwner(storedResultOwner))
      ? settledError
      : null
  // Pending only while the runner holds an admitted request for this query, so an abort,
  // workspace switch or owner change can never leave the field spinning.
  const textPending = (textQueryActive && pendingQuery === query) || deferredLagging

  return {
    deferredResults,
    deferredIsLive,
    deferredLagging,
    textQueryActive,
    textRows,
    textError,
    textNotice,
    textPending
  }
}
