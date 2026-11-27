import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import {
  createFileSearchResultOwner,
  type FileSearchResultOwner
} from '@/lib/files/search/file-search-result-owner'
import { getRuntimeFileSearchRejectedField } from '@/runtime/files/search/runtime-file-search-bounds'
import { searchRuntimeFiles } from '@/runtime/files/search/runtime-file-search-client'
import { useAppStore } from '@/store/index'
import {
  getExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import type { SearchResult } from '../../../../../../shared/file-search/code-search-types'
import type { FileSearchWorktreeState } from '@/store/slices/editor/types/file-search-worktree-state'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { runWithFinally } from '@/lib/run-with-finally'

const SEARCH_DEBOUNCE_MS = 300
export const TEXT_SEARCH_MIN_QUERY_LENGTH = 2
const SEARCH_MAX_RESULTS = 2000

/** One-character text scans of a large repo cost the most and fill the result cap with noise. */
export function isTextSearchQuery(query: string): boolean {
  return query.trim().length >= TEXT_SEARCH_MIN_QUERY_LENGTH
}

export function getTextSearchTooLongMessage(): string {
  return translate('fileSearch.textTooLong', 'Search text is too long')
}

type UpdateSearchState = (updates: {
  query?: string
  error?: string | null
  loading?: boolean
  results?: SearchResult | null
  resultOwner?: FileSearchResultOwner | null
}) => void

type ExecuteSearchOptions = {
  /** Seeded searches (search selection, Find in Folder) are explicit, so they run at any length. */
  allowShortQuery?: boolean
}

type UseFileSearchRunnerArgs = {
  activeWorktreeId: string | null
  worktreePath: string | null
  updateActiveSearchState: UpdateSearchState
}

/** What a scan ran with; a publish is dropped once the store no longer describes the same search. */
type SearchSnapshot = {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegex: boolean
  includePattern: string
  excludePattern: string
  searchRevision: number | undefined
}

function takeSnapshot(
  query: string,
  state: FileSearchWorktreeState | undefined,
  searchRevision: number | undefined
): SearchSnapshot {
  return {
    query,
    caseSensitive: state?.caseSensitive ?? false,
    wholeWord: state?.wholeWord ?? false,
    useRegex: state?.useRegex ?? false,
    includePattern: state?.includePattern ?? '',
    excludePattern: state?.excludePattern ?? '',
    searchRevision
  }
}

function snapshotStillCurrent(snapshot: SearchSnapshot, worktreeId: string): boolean {
  const state = useAppStore.getState().fileSearchStateByWorktree[worktreeId]
  const current = takeSnapshot(state?.query ?? '', state, state?.searchRevision)
  return (
    current.query === snapshot.query &&
    current.caseSensitive === snapshot.caseSensitive &&
    current.wholeWord === snapshot.wholeWord &&
    current.useRegex === snapshot.useRegex &&
    current.includePattern === snapshot.includePattern &&
    current.excludePattern === snapshot.excludePattern &&
    current.searchRevision === snapshot.searchRevision
  )
}

export function useFileSearchRunner({
  activeWorktreeId,
  worktreePath,
  updateActiveSearchState
}: UseFileSearchRunnerArgs): {
  executeSearch: (query: string, options?: ExecuteSearchOptions) => void
  cancelPendingSearch: () => void
  /** The query whose scan is debouncing or running, or null once it settles or is cancelled. */
  pendingQuery: string | null
  /** Read at event time so two activations in one tick never both admit. */
  pendingQueryRef: RefObject<string | null>
  /** Advances once per settled scan, so equal outcomes of two scans are still told apart. */
  settledGeneration: number
} {
  const runtimeEnvironmentId = useAppStore((state) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(state, activeWorktreeId)
  )
  const executionHostId = useAppStore((state) =>
    getExecutionHostIdForWorktree(state, activeWorktreeId)
  )
  // Why: a workspace two hosts publish names no owner, so either host's results would mislead.
  const ownerIsTwin = useAppStore((state) => isTwinWorkspace(state, activeWorktreeId))
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Reject out-of-order completions so old searches cannot overwrite newer queries.
  const latestSearchIdRef = useRef(0)
  const searchControllerRef = useRef<AbortController | null>(null)
  const pendingQueryRef = useRef<string | null>(null)
  const [pendingQuery, setPendingQuery] = useState<string | null>(null)
  const [settledGeneration, setSettledGeneration] = useState(0)

  const cancelPendingSearch = useCallback(() => {
    const interrupted = searchControllerRef.current !== null || searchTimerRef.current !== null
    searchControllerRef.current?.abort()
    searchControllerRef.current = null
    latestSearchIdRef.current += 1
    if (searchTimerRef.current) {
      clearTimeout(searchTimerRef.current)
      searchTimerRef.current = null
    }
    pendingQueryRef.current = null
    setPendingQuery(null)
    updateActiveSearchState({
      loading: false,
      ...(interrupted ? { results: null, resultOwner: null } : {})
    })
  }, [updateActiveSearchState])

  const executeSearch = useCallback(
    (query: string, options?: ExecuteSearchOptions) => {
      searchControllerRef.current?.abort()
      searchControllerRef.current = null
      latestSearchIdRef.current += 1
      const searchId = latestSearchIdRef.current
      pendingQueryRef.current = query
      setPendingQuery(query)
      // Why: a seed written after this admission invalidates it, even when the timer fires later.
      const admittedWorktreeId = activeWorktreeId
      const admittedRevision = admittedWorktreeId
        ? useAppStore.getState().fileSearchStateByWorktree[admittedWorktreeId]?.searchRevision
        : undefined

      if (searchTimerRef.current) {
        clearTimeout(searchTimerRef.current)
        searchTimerRef.current = null
      }

      const settle = (): void => {
        if (latestSearchIdRef.current === searchId) {
          pendingQueryRef.current = null
          setPendingQuery(null)
          setSettledGeneration(searchId)
        }
      }

      // Why: typing shares this field with the name filter, so every store write waits for the pause.
      searchTimerRef.current = setTimeout(async () => {
        searchTimerRef.current = null
        if (
          latestSearchIdRef.current !== searchId ||
          (admittedWorktreeId &&
            useAppStore.getState().fileSearchStateByWorktree[admittedWorktreeId]?.searchRevision !==
              admittedRevision)
        ) {
          settle()
          return
        }
        // Why: a skipped scan settles with its reason, so the field neither spins nor claims "No results".
        if (!worktreePath || !activeWorktreeId || ownerIsTwin) {
          updateActiveSearchState({
            query,
            error: translate('fileSearch.unavailable', 'Not available here'),
            results: null,
            resultOwner: null,
            loading: false
          })
          settle()
          return
        }

        const currentSearchState =
          useAppStore.getState().fileSearchStateByWorktree[activeWorktreeId]
        if (
          getRuntimeFileSearchRejectedField({
            query,
            includePattern: currentSearchState?.includePattern || undefined,
            excludePattern: currentSearchState?.excludePattern || undefined
          })
        ) {
          // Why: an oversized input was never searched, so it must not read as a complete miss.
          updateActiveSearchState({
            query,
            error: getTextSearchTooLongMessage(),
            results: null,
            resultOwner: null,
            loading: false
          })
          settle()
          return
        }
        if (options?.allowShortQuery ? !query.trim() : !isTextSearchQuery(query)) {
          updateActiveSearchState({
            query,
            error: null,
            results: null,
            resultOwner: null,
            loading: false
          })
          settle()
          return
        }
        // Why: publish the pending state without the previous query's rows so none stay activatable.
        updateActiveSearchState({
          query,
          error: null,
          loading: true,
          results: null,
          resultOwner: null
        })
        // Results outlive navigation; clicks must retain the route that produced them.
        const resultOwner = createFileSearchResultOwner(activeWorktreeId, runtimeEnvironmentId, {
          rootPath: worktreePath,
          executionHostId
        })
        const controller = new AbortController()
        searchControllerRef.current = controller
        const state = useAppStore.getState()
        const activeSearchState = state.fileSearchStateByWorktree[activeWorktreeId]
        const snapshot = takeSnapshot(query, activeSearchState, admittedRevision)
        const canPublish = (): boolean =>
          latestSearchIdRef.current === searchId && snapshotStillCurrent(snapshot, activeWorktreeId)
        await runWithFinally(
          async () => {
            try {
              const connectionId = getConnectionId(activeWorktreeId) ?? undefined
              if (
                getRuntimeFileSearchRejectedField({
                  query,
                  includePattern: activeSearchState?.includePattern || undefined,
                  excludePattern: activeSearchState?.excludePattern || undefined
                })
              ) {
                if (canPublish()) {
                  updateActiveSearchState({
                    error: getTextSearchTooLongMessage(),
                    results: null,
                    resultOwner: null
                  })
                }
              }
              const results = await searchRuntimeFiles(
                {
                  target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
                  worktreeId: activeWorktreeId,
                  worktreePath,
                  connectionId
                },
                {
                  query,
                  rootPath: worktreePath,
                  caseSensitive: activeSearchState?.caseSensitive ?? false,
                  wholeWord: activeSearchState?.wholeWord ?? false,
                  useRegex: activeSearchState?.useRegex ?? false,
                  includePattern: activeSearchState?.includePattern || undefined,
                  excludePattern: activeSearchState?.excludePattern || undefined,
                  maxResults: SEARCH_MAX_RESULTS
                },
                controller.signal
              )
              if (canPublish()) {
                updateActiveSearchState({ results, resultOwner })
              }
            } catch (err) {
              if (controller.signal.aborted) {
                return
              }
              console.error('Search failed:', err)
              if (canPublish()) {
                updateActiveSearchState({
                  results: null,
                  error:
                    readIpcErrorDetail(err) ??
                    translate('fileSearch.failed', 'Search failed. Try again.'),
                  resultOwner
                })
              }
            }
          },
          () => {
            if (searchControllerRef.current === controller) {
              searchControllerRef.current = null
            }
            // Why: only the latest request owns loading; a dropped publish must not leave it spinning.
            if (latestSearchIdRef.current === searchId) {
              updateActiveSearchState({ loading: false })
            }
            settle()
          }
        )
      }, SEARCH_DEBOUNCE_MS)
    },
    [
      activeWorktreeId,
      updateActiveSearchState,
      worktreePath,
      executionHostId,
      runtimeEnvironmentId,
      ownerIsTwin
    ]
  )

  useEffect(
    () => cancelPendingSearch,
    [cancelPendingSearch, worktreePath, executionHostId, runtimeEnvironmentId]
  )

  return { executeSearch, cancelPendingSearch, pendingQuery, pendingQueryRef, settledGeneration }
}
