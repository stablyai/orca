import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import { getRuntimeFileListTarget, useKeyedExcludeRequest } from './quick-open-file-list-target'

import {
  mergeQuickOpenRecentCandidates,
  clearQuickOpenRecentCache,
  useQuickOpenRecentCache
} from './quick-open-recent-validation'
import { useStaleFileListReload } from './use-stale-file-list-reload'
import { useEffect, useMemo, useRef, useState } from 'react'

import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { isQuickOpenRemoteQueryTooLarge } from '../../../../../shared/quick-open/quick-open-path-search'
import { QUICK_OPEN_LISTING_MAX_RESULTS } from '../../../../../shared/quick-open/quick-open-listing-limits'
import {
  cancelRuntimeFileList,
  listRuntimeFiles,
  searchRuntimeFilePaths
} from '@/runtime/files/search/runtime-file-search-client'
import { debounceRuntimeFileRequest } from '@/runtime/files/runtime-file-request-debounce'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { errorMessage } from '../../../../../shared/errors/error-message'
import {
  cappedNameFilter,
  isRemoteFileListingNearByteLimit,
  nextCappedLocalListing,
  useCappedListingHostSearch,
  type CappedListingHostSearch,
  type CappedLocalListing
} from '@/components/file-actions/quick-open/quick-open-capped-local-listing'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { useFileListWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useWorktreesForRepo } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import type { FileExplorerOperationOwner } from '@/lib/files/explorer/file-explorer-types'
import {
  getFileExplorerOwnerUnresolvedMessage,
  getFileExplorerOperationRoute,
  useFileListOperationOwner
} from '@/lib/files/explorer/file-explorer-operation-owner'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'

export type RuntimeFileListState = {
  files: string[]
  loading: boolean
  loadError: string | null
  recentError?: string | null
  truncated?: boolean
  operationOwner?: FileExplorerOperationOwner
  /** The host never listed this query (too large for a remote path search), so empty is not a miss. */
  querySkipped?: boolean
  /** The host's own search, for a capped listing requested with a `whenCapped` search. */
  hostSearch?: CappedListingHostSearch
}

/** Files settled for one request key; local listings key without the query, so they answer every query. */
type RuntimeFileListing = {
  requestKey: string
  files: string[]
  truncated: boolean
  recentError?: string | null
}

const NO_LISTING: RuntimeFileListing = { requestKey: '', files: [], truncated: false }

function resolveCappedHostSearch(
  active: boolean,
  isRemoteHost: boolean,
  query: string | undefined
): { query: string; skipped: boolean } {
  const trimmed = active ? (query?.trim() ?? '') : ''
  const skipped = isRemoteHost && isQuickOpenRemoteQueryTooLarge(trimmed)
  return { query: skipped ? '' : trimmed, skipped }
}

export function useRuntimeFileListForWorktree({
  enabled,
  worktreeId,
  folderHostId,
  query,
  whenCapped,
  recentPaths,
  refreshNonce = 0,
  scopePath,
  hideDotfiles,
  reloadWhenStale
}: {
  enabled: boolean
  worktreeId: string | null
  /** Names a folder's host when the folder is not the selected workspace. */
  folderHostId?: ExecutionHostId
  query?: string
  recentPaths?: readonly string[]
  /** When a local listing hits its cap, re-list with `query` applied as the Explorer name filter on the host,
   *  or keep the listing and also return the host's best-ranked matches for `query`.
   *  `search-host` lists remote hosts in full too; `search-local-host` leaves them answering each query. */
  whenCapped?: 'filter-on-host' | 'search-host' | 'search-local-host'
  /** Bump to force a fresh directory listing even when query and scope stay unchanged. */
  refreshNonce?: number
  /** Root-relative folder a paired host's path search is limited to. */
  scopePath?: string
  hideDotfiles?: boolean
  /** Reload a reused local listing behind its current rows once typing pauses after its files changed. */
  reloadWhenStale?: boolean
}): RuntimeFileListState {
  // Why: folder workspaces live in the known-worktree catalog, not worktreesByRepo.
  const worktree = useFileListWorktree(worktreeId, folderHostId)
  const worktreePath = workspaceFileRoot(worktree)
  const repoWorktrees = useWorktreesForRepo(worktree?.repoId ?? null)
  const [listing, setListing] = useState(NO_LISTING)
  const [loadingRequest, setLoadingRequest] = useState({ requestKey: '', loading: false })
  const [loadError, setLoadError] = useState<string | null>(null)
  const [cappedListing, setCappedListing] = useState<CappedLocalListing | null>(null)
  const [listedOperationOwner, setListedOperationOwner] = useState<FileExplorerOperationOwner>({
    kind: 'unresolved'
  })
  const consumedRefreshNonceRef = useRef(refreshNonce)

  const target = useMemo(
    () => getRuntimeFileListTarget(worktreeId, worktreePath, repoWorktrees),
    [repoWorktrees, worktreeId, worktreePath]
  )
  const excludeRequest = useKeyedExcludeRequest(target.excludeRequest)

  const operationOwner = useFileListOperationOwner(worktreeId, folderHostId)
  const operationOwnerKey = JSON.stringify(operationOwner)
  const operationOwnerRef = useRef(operationOwner)
  operationOwnerRef.current = operationOwner
  const operationRoute = getFileExplorerOperationRoute(operationOwner)
  const operationRouteAvailable = operationRoute !== null
  const connectionId = operationRoute?.connectionId
  const runtimeEnvironmentId =
    operationOwner.kind === 'runtime' ? operationOwner.environmentId : null
  const activeTargetStatus = useAppStoreKey('sshConnectionStates', (sshConnectionStates) =>
    connectionId ? sshConnectionStates.get(connectionId)?.status : undefined
  )
  const connectionPending =
    activeTargetStatus === 'connecting' ||
    activeTargetStatus === 'deploying-relay' ||
    activeTargetStatus === 'reconnecting'
  const isRemoteHost = runtimeEnvironmentId !== null || connectionId !== undefined
  // Why: Quick Open (`search-host`) filters a complete remote list locally; Explorer keeps host queries.
  const usesRuntimePathSearch = isRemoteHost && query !== undefined && whenCapped !== 'search-host'
  const remoteQuery = usesRuntimePathSearch ? query.trim() : ''
  // Only a paired host applies the folder; elsewhere a new folder must not repeat the listing.
  const hostScopePath = usesRuntimePathSearch && runtimeEnvironmentId ? scopePath : undefined
  const hostHideDotfiles = usesRuntimePathSearch && runtimeEnvironmentId ? hideDotfiles : undefined
  const remoteQueryTooLarge = usesRuntimePathSearch && isQuickOpenRemoteQueryTooLarge(remoteQuery)
  const includeIgnored = useAppStoreKey(
    'settings',
    (settings) => settings?.showGitIgnoredFiles ?? true
  )
  const followSymlinks = useAppStoreKey(
    'settings',
    (settings) => settings?.followSymlinkedDirectories ?? false
  )
  const recentKey = JSON.stringify(recentPaths ?? [])
  const scope = `${worktreePath ?? ''}\n${operationOwnerKey}\n${excludeRequest.key}\n${includeIgnored}\n${followSymlinks}\n${activeTargetStatus ?? ''}`
  const listingKey = `${scope}\n${refreshNonce}`
  // Why: a capped listing can omit matches, so only then pay for a host scan per query; Refresh keeps it capped.
  const capped = !usesRuntimePathSearch && cappedListing?.scope === scope ? whenCapped : undefined
  const hostNameFilter =
    capped === 'filter-on-host' ? cappedNameFilter(cappedListing, listingKey, query) : ''
  const cappedHostSearch = resolveCappedHostSearch(
    enabled && (capped === 'search-host' || capped === 'search-local-host'),
    isRemoteHost,
    query
  )
  const hostSearch = useCappedListingHostSearch({
    query: cappedHostSearch.query,
    listingKey,
    worktreeId,
    worktreePath,
    runtimeEnvironmentId,
    connectionId,
    includeIgnored,
    followSymlinks,
    excludePaths: excludeRequest.paths
  })
  const eligibilityKey = `${listingKey}\n${recentKey}`
  const eligibleRecentCache = useQuickOpenRecentCache(enabled, eligibilityKey)
  const requestKey = `${listingKey}\n${recentKey}${usesRuntimePathSearch ? `\n${remoteQuery}\n${hostScopePath ?? ''}\n${hostHideDotfiles ?? false}` : ''}${hostNameFilter ? `\nname-filter\n${hostNameFilter}` : ''}`
  // Hide results immediately on request-key changes, before passive effects start the replacement request.
  const currentListing = listing.requestKey === requestKey ? listing : NO_LISTING
  const startsRequest =
    enabled &&
    target.canList &&
    operationRouteAvailable &&
    !(usesRuntimePathSearch && remoteQueryTooLarge)
  // In the same render/effect gap, report upcoming-request loading instead of a false no-results state.
  const loading = loadingRequest.requestKey === requestKey ? loadingRequest.loading : startsRequest

  const { reloads, staleRef } = useStaleFileListReload({
    enabled: reloadWhenStale && enabled && !usesRuntimePathSearch && !capped,
    rootPath: worktreePath,
    files: currentListing.files,
    listed: currentListing !== NO_LISTING && !loading,
    query
  })
  const startedReloadsRef = useRef(0)
  useEffect(() => {
    // The request key stays the same, so the current rows stay until the new ones replace them.
    const inBackground = startedReloadsRef.current !== reloads
    startedReloadsRef.current = reloads
    if (!enabled) {
      setCappedListing(null)
      setLoadingRequest({ requestKey, loading: false })
      setListedOperationOwner({ kind: 'unresolved' })
      return
    }

    if (!target.canList || !worktreeId || !worktreePath || !operationRouteAvailable) {
      setListing(NO_LISTING)
      setListedOperationOwner({ kind: 'unresolved' })
      setLoadError(!operationRouteAvailable ? getFileExplorerOwnerUnresolvedMessage() : null)
      setLoadingRequest({ requestKey, loading: false })
      return
    }

    let cancelled = false
    setLoadError(null)
    setCappedListing((prev) => (prev?.scope === scope ? prev : null))

    if (usesRuntimePathSearch && remoteQueryTooLarge) {
      setListing(NO_LISTING)
      setLoadingRequest({ requestKey, loading: false })
      setListedOperationOwner(operationOwnerRef.current)
      return
    }

    staleRef.current = false
    if (!inBackground) {
      setLoadingRequest({ requestKey, loading: true })
    }

    const excludePaths = excludeRequest.paths.length > 0 ? excludeRequest.paths : undefined
    const requestToken = createBrowserUuid()
    const requestAbortController = new AbortController()
    const requestOperationOwner = operationOwnerRef.current
    const requestContext = {
      target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
      worktreeId,
      worktreePath,
      connectionId
    }

    const listFiles = (nameFilter?: string) =>
      listRuntimeFiles(requestContext, {
        includeIgnored,
        ...(includeIgnored === false ? { allowLegacyIncludeIgnored: true } : {}),
        followSymlinks,
        rootPath: worktreePath,
        excludePaths,
        requestToken,
        maxResults: QUICK_OPEN_LISTING_MAX_RESULTS,
        ...(nameFilter ? { nameFilter } : {}),
        signal: requestAbortController.signal
      }).then((files) => ({
        // A full caller-capped or byte-budget-near page may have more paths; surface possible truncation instead of silently calling it complete (#12547).
        files,
        truncated:
          files.length >= QUICK_OPEN_LISTING_MAX_RESULTS ||
          (isRemoteHost && isRemoteFileListingNearByteLimit(files))
      }))
    const request =
      usesRuntimePathSearch && remoteQuery.length > 0
        ? debounceRuntimeFileRequest(120, requestAbortController.signal, () => {
            // Why: only the first search that runs after a Refresh click bypasses the legacy cache.
            const refresh = refreshNonce !== consumedRefreshNonceRef.current
            consumedRefreshNonceRef.current = refreshNonce
            return searchRuntimeFilePaths(requestContext, {
              includeIgnored,
              ...(includeIgnored === false ? { allowLegacyIncludeIgnored: true } : {}),
              followSymlinks,
              query: remoteQuery,
              limit: 32,
              excludePaths,
              scopePath: hostScopePath,
              hideDotfiles: hostHideDotfiles,
              ...(connectionId ? { requestToken } : {}),
              refresh,
              signal: requestAbortController.signal
            })
          })
        : hostNameFilter
          ? debounceRuntimeFileRequest(120, requestAbortController.signal, () =>
              listFiles(hostNameFilter)
            )
          : listFiles()

    void request
      .then((result) => {
        if (cancelled) {
          return
        }
        const publish = (next: typeof result & { recentError?: string }): void => {
          if (!cancelled) {
            setListing({ requestKey, ...next })
            setListedOperationOwner(requestOperationOwner)
          }
        }
        publish(result)
        setLoadingRequest({ requestKey, loading: false })
        // Why: a remote host whose workspace is on SSH answers `files.listAll` with `[]`; keep host search without marking empty folders truncated.
        const mayNeedHostSearch = result.truncated || (isRemoteHost && result.files.length === 0)
        if (!usesRuntimePathSearch && !hostNameFilter) {
          setCappedListing((prev) => nextCappedLocalListing(prev, scope, mayNeedHostSearch))
        }
        return mergeQuickOpenRecentCandidates({
          result,
          completeInventory:
            !mayNeedHostSearch &&
            !hostNameFilter &&
            (!usesRuntimePathSearch || remoteQuery.length === 0),
          candidatePaths: JSON.parse(recentKey),
          cache: eligibleRecentCache,
          key: eligibilityKey,
          context: requestContext,
          options: {
            rootPath: worktreePath,
            includeIgnored,
            ...(includeIgnored === false ? { allowLegacyIncludeIgnored: true } : {}),
            followSymlinks,
            excludePaths
          },
          cancelled: () => cancelled
        }).then((merged) => {
          if (merged) {
            publish(merged)
          }
        })
      })
      .catch((error) => {
        if (!cancelled) {
          setLoadingRequest({ requestKey, loading: false })
        }
        if (!cancelled && inBackground) {
          staleRef.current = true
        } else if (!cancelled && hostNameFilter) {
          // Why: a failed host scan falls back to filtering the capped listing, not an error.
          setCappedListing((current) => current && { ...current, failedListingKey: listingKey })
        } else if (!cancelled) {
          setListing(NO_LISTING)
          if (isRemoteHost && whenCapped === 'search-host') {
            // Why: a failed remote list still falls back to host search once the user types.
            setCappedListing((prev) => nextCappedLocalListing(prev, scope, true))
          }
          // Main's typed refusals (WslDistroStoppedError: …) arrive with their class name; drop it too.
          setLoadError(readIpcErrorDetail(error) ?? errorMessage(error))
        }
      })

    return () => {
      cancelled = true
      requestAbortController.abort()
      // Abort host/relay scans on close/workspace switch; abandoned SSH scans would starve filesystem RPCs past their 30s timeout (#7721).
      clearQuickOpenRecentCache(eligibleRecentCache, true)
      cancelRuntimeFileList(requestContext, requestToken)
    }
  }, [
    enabled,
    eligibleRecentCache,
    recentKey,
    eligibilityKey,
    includeIgnored,
    followSymlinks,
    excludeRequest,
    connectionId,
    operationOwnerKey,
    operationRouteAvailable,
    requestKey,
    hostNameFilter,
    listingKey,
    scope,
    runtimeEnvironmentId,
    target.canList,
    worktreeId,
    worktreePath,
    remoteQuery,
    remoteQueryTooLarge,
    isRemoteHost,
    usesRuntimePathSearch,
    whenCapped,
    refreshNonce,
    reloads,
    staleRef,
    hostScopePath,
    hostHideDotfiles
  ])

  const visibleLoadError =
    isRemoteHost && cappedHostSearch.query
      ? currentListing.files.length === 0
        ? (hostSearch.error ?? null)
        : null
      : loadError

  return {
    files: currentListing.files,
    loading: loading || connectionPending,
    loadError: visibleLoadError,
    truncated: visibleLoadError ? false : (hostSearch.truncated ?? currentListing.truncated),
    hostSearch,
    recentError: currentListing.recentError,
    operationOwner: listedOperationOwner,
    querySkipped: (enabled && remoteQueryTooLarge) || cappedHostSearch.skipped
  }
}
