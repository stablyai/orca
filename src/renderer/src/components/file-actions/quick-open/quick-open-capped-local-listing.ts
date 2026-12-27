import { useEffect, useState } from 'react'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { QUICK_OPEN_RESULT_LIMIT } from '../../../../../shared/quick-open/quick-open-path-search'
import { splitFileNameFilterTokens } from '../../../../../shared/file-listing/file-name-filter-tokens'
import { debounceRuntimeFileRequest } from '@/runtime/files/runtime-file-request-debounce'
import {
  cancelRuntimeFileList,
  searchRuntimeFilePaths
} from '@/runtime/files/search/runtime-file-search-client'

/** Last capped local listing; name filters re-list such workspaces on the host. */
export type CappedLocalListing = {
  scope: string
  /** The listing whose host filter failed; a Refresh starts a new listing, so it retries. */
  failedListingKey: string | null
}

export function nextCappedLocalListing(
  current: CappedLocalListing | null,
  scope: string,
  truncated: boolean
): CappedLocalListing | null {
  // Why: a failed host filter stays failed so re-listing the same workspace does not retry it.
  return truncated
    ? {
        scope,
        failedListingKey: current?.scope === scope ? current.failedListingKey : null
      }
    : null
}

/** The Explorer name filter the host applies instead; empty once the host failed to. */
export function cappedNameFilter(
  listing: CappedLocalListing | null,
  listingKey: string,
  query = ''
): string {
  return listing && listing.failedListingKey !== listingKey
    ? splitFileNameFilterTokens(query).join(' ')
    : ''
}

export type CappedListingHostSearch = {
  matches: string[]
  /** This query's answer has not arrived; `matches` are the previous query's. */
  pending: boolean
  /** Undefined until this query's answer arrives. */
  truncated?: boolean
}

const NO_MATCHES: string[] = []

/** The host's best matches across the whole workspace for a listing that hit its cap; an empty `query` asks nothing. */
export function useCappedListingHostSearch({
  query,
  listingKey,
  worktreePath,
  includeIgnored,
  followSymlinks,
  excludePaths
}: {
  query: string
  listingKey: string
  worktreePath: string | null
  includeIgnored: boolean
  followSymlinks: boolean
  excludePaths: string[]
}): CappedListingHostSearch {
  const [answer, setAnswer] = useState({
    listingKey: '',
    query: '',
    files: NO_MATCHES,
    truncated: false
  })

  useEffect(() => {
    if (!query) {
      return
    }
    const controller = new AbortController()
    const requestToken = createBrowserUuid()
    const context = { target: { kind: 'local' as const }, worktreeId: null, worktreePath }
    const settle = (result: { files: string[]; truncated: boolean }): void => {
      if (!controller.signal.aborted) {
        setAnswer({ listingKey, query, ...result })
      }
    }
    const request = debounceRuntimeFileRequest(120, controller.signal, () =>
      searchRuntimeFilePaths(context, {
        query,
        limit: QUICK_OPEN_RESULT_LIMIT,
        includeIgnored,
        followSymlinks,
        excludePaths,
        requestToken
      })
    )
    // Why: a failed host scan leaves the capped listing's own results, not an error.
    void request.then(settle, () => settle({ files: NO_MATCHES, truncated: true }))
    return () => {
      controller.abort()
      cancelRuntimeFileList(context, requestToken)
    }
  }, [query, listingKey, worktreePath, includeIgnored, followSymlinks, excludePaths])

  if (!query) {
    return { matches: NO_MATCHES, pending: false }
  }
  const sameListing = answer.listingKey === listingKey
  const settled = sameListing && answer.query === query
  return {
    // The previous query's matches still exist, so they stay rankable until this query's arrive.
    matches: sameListing ? answer.files : NO_MATCHES,
    pending: !settled,
    ...(settled ? { truncated: answer.truncated } : {})
  }
}
