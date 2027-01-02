import { useEffect, useState } from 'react'
import { createNonSecureContextUuid as createBrowserUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  getPreparedQuickOpenFiles,
  QUICK_OPEN_RESULT_LIMIT,
  rankQuickOpenFiles
} from '#shared/quick-open/quick-open-path-search'
import { findQuickOpenDiffTarget } from '#shared/quick-open/quick-open-query-target'
import { splitFileNameFilterTokens } from '#shared/file-listing/file-name-filter-tokens'
import { REMOTE_RPC_MAX_CONTENT_BYTES } from '#shared/remote-runtime/rpc/remote-rpc-content-budget'
import { getUtf8ByteLength } from '#shared/text/utf8-byte-limits'
import { errorMessage } from '#shared/errors/error-message'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { debounceRuntimeFileRequest } from '@/runtime/files/runtime-file-request-debounce'
import {
  cancelRuntimeFileList,
  searchRuntimeFilePaths
} from '@/runtime/files/search/runtime-file-search-client'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'

const REMOTE_LISTING_COMPLETE_BYTE_LIMIT = REMOTE_RPC_MAX_CONTENT_BYTES - 64 * 1024
const REMOTE_HOST_SEARCH_LIMIT = 32

/** True when a remote `files.listAll` reply is within 64 KiB of the host's byte cap, so paths may have been dropped. */
export function isRemoteFileListingNearByteLimit(files: readonly string[]): boolean {
  let bytes = 2
  for (let i = 0; i < files.length; i += 1) {
    bytes += getUtf8ByteLength(JSON.stringify(files[i])) + (i === 0 ? 0 : 1)
    if (bytes >= REMOTE_LISTING_COMPLETE_BYTE_LIMIT) {
      return true
    }
  }
  return false
}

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

export function hasCappedListingMatch(query: string, files: readonly string[]): boolean {
  return (
    files.length > 0 &&
    (rankQuickOpenFiles(query, getPreparedQuickOpenFiles(files), 1).length > 0 ||
      findQuickOpenDiffTarget(query, { pathQuery: query }, files) !== null)
  )
}

export type CappedListingHostSearch = {
  matches: string[]
  /** This query's answer has not arrived; `matches` are the previous query's. */
  pending: boolean
  /** Undefined until this query's answer arrives. */
  truncated?: boolean
  /** Undefined until this query's answer arrives; null on success, message on failure. */
  error?: string | null
}

const NO_MATCHES: string[] = []

/** The host's best matches across the whole workspace for a listing that hit its cap; an empty `query` asks nothing. */
export function useCappedListingHostSearch({
  query,
  listingKey,
  worktreeId,
  worktreePath,
  runtimeEnvironmentId,
  connectionId,
  includeIgnored,
  followSymlinks,
  excludePaths
}: {
  query: string
  listingKey: string
  worktreeId: string | null
  worktreePath: string | null
  runtimeEnvironmentId: string | null
  connectionId?: string
  includeIgnored: boolean
  followSymlinks: boolean
  excludePaths: string[]
}): CappedListingHostSearch {
  const [answer, setAnswer] = useState({
    searchId: 0,
    listingKey: '',
    files: NO_MATCHES,
    truncated: false,
    error: ''
  })
  const [search, setSearch] = useState({ id: 1, listingKey, query })
  if (search.listingKey !== listingKey || search.query !== query) {
    setSearch({ id: search.id + 1, listingKey, query })
  }

  useEffect(() => {
    if (!query) {
      return
    }
    const controller = new AbortController()
    const requestToken = createBrowserUuid()
    const isRemote = runtimeEnvironmentId !== null || connectionId !== undefined
    const context = {
      target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
      worktreeId,
      worktreePath,
      connectionId
    }
    const settle = (result: { files: string[]; truncated: boolean; error: string }): void => {
      if (!controller.signal.aborted) {
        setAnswer({ searchId: search.id, listingKey, ...result })
      }
    }
    const request = debounceRuntimeFileRequest(120, controller.signal, () =>
      searchRuntimeFilePaths(context, {
        query,
        limit: isRemote ? REMOTE_HOST_SEARCH_LIMIT : QUICK_OPEN_RESULT_LIMIT,
        includeIgnored,
        ...(includeIgnored === false ? { allowLegacyIncludeIgnored: true } : {}),
        followSymlinks,
        excludePaths,
        ...(runtimeEnvironmentId === null ? { requestToken } : {}),
        signal: controller.signal
      })
    )
    // Why: a failed host scan leaves matching capped-listing results, or surfaces the error when none match.
    void request.then(
      (result) => settle({ ...result, error: '' }),
      (error: unknown) =>
        settle({
          files: NO_MATCHES,
          truncated: true,
          error: readIpcErrorDetail(error) ?? errorMessage(error)
        })
    )
    return () => {
      controller.abort()
      cancelRuntimeFileList(context, requestToken)
    }
  }, [
    search.id,
    query,
    listingKey,
    worktreeId,
    worktreePath,
    runtimeEnvironmentId,
    connectionId,
    includeIgnored,
    followSymlinks,
    excludePaths
  ])

  if (!query) {
    return { matches: NO_MATCHES, pending: false }
  }
  const sameListing = answer.listingKey === listingKey
  const settled = sameListing && answer.searchId === search.id
  return {
    // The previous query's matches still exist, so they stay rankable until this query's arrive.
    matches: sameListing ? answer.files : NO_MATCHES,
    pending: !settled,
    ...(settled ? { truncated: answer.truncated, error: answer.error || null } : {})
  }
}
