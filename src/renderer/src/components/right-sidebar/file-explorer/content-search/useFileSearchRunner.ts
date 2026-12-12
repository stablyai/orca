import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { translate } from '@/i18n/i18n'
import { RuntimeRpcDeadlineError } from '@/runtime/rpc/calls/abortable-runtime-environment-call'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { getConnectionId } from '@/lib/workspace/ownership/connection-context'
import { createFileSearchResultOwner } from '@/lib/files/search/file-search-result-owner'
import { getRuntimeFileSearchRejectedField } from '@/runtime/files/search/runtime-file-search-bounds'
import { searchRuntimeFiles } from '@/runtime/files/search/runtime-file-search-client'
import { useAppStore } from '@/store/index'
import type { FileSearchResultsQuery } from '@/store/slices/editor/types/file-search-worktree-state'
import {
  getTextSearchTooLongMessage,
  settleUnsearchableQuery,
  type UpdateSearchState
} from './file-search-query-eligibility'
import {
  getExecutionHostIdForWorktree,
  runtimeEnvironmentIdOrLocalUnlessTwin
} from '@/lib/workspace/ownership/worktree-runtime-owner'
import { isTwinWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import {
  isFileSearchRequestSnapshotCurrent,
  takeFileSearchRequestSnapshot
} from './file-search-request-snapshot'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import { runWithFinally } from '@/lib/run-with-finally'

const SEARCH_DEBOUNCE_MS = 300
const SEARCH_MAX_RESULTS = 2000

type ExecuteSearchOptions = {
  /** Seeded searches (search selection, Find in Folder) are explicit, so they run at any length. */
  allowShortQuery?: boolean
}

export function getTextSearchTimeoutMessage(): string {
  return translate('fileSearch.textTimedOut', 'Search timed out')
}

type UseFileSearchRunnerArgs = {
  activeWorktreeId: string | null
  worktreePath: string | null
  updateActiveSearchState: UpdateSearchState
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
      ...(interrupted ? { results: null, resultOwner: null, resultsQuery: null } : {})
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
        const stateAtDispatch = useAppStore.getState()
        if (
          latestSearchIdRef.current !== searchId ||
          (admittedWorktreeId &&
            (stateAtDispatch.fileSearchStateByWorktree[admittedWorktreeId]?.searchRevision !==
              admittedRevision ||
              runtimeEnvironmentIdOrLocalUnlessTwin(stateAtDispatch, admittedWorktreeId) !==
                runtimeEnvironmentId ||
              getExecutionHostIdForWorktree(stateAtDispatch, admittedWorktreeId) !==
                executionHostId ||
              isTwinWorkspace(stateAtDispatch, admittedWorktreeId) !== ownerIsTwin))
        ) {
          settle()
          return
        }
        const currentSearchState = activeWorktreeId
          ? stateAtDispatch.fileSearchStateByWorktree[activeWorktreeId]
          : undefined
        const rejectedField = getRuntimeFileSearchRejectedField({
          query,
          includePattern: currentSearchState?.includePattern || undefined,
          excludePattern: currentSearchState?.excludePattern || undefined
        })
        if (
          settleUnsearchableQuery({
            query,
            rejectedField,
            worktreePath,
            activeWorktreeId,
            ownerIsTwin,
            allowShortQuery: options?.allowShortQuery,
            updateActiveSearchState,
            settle
          })
        ) {
          return
        }
        // The guard above already rejected a missing path; this narrows it for the publish below.
        if (!activeWorktreeId || !worktreePath) {
          return
        }
        // Why: publish the pending state without the previous query's rows so none stay activatable.
        updateActiveSearchState({
          query,
          error: null,
          loading: true,
          results: null,
          resultOwner: null,
          resultsQuery: null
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
        const snapshot = takeFileSearchRequestSnapshot(query, activeSearchState, admittedRevision)
        const canPublish = (): boolean =>
          latestSearchIdRef.current === searchId &&
          isFileSearchRequestSnapshotCurrent(snapshot, activeWorktreeId) &&
          getExecutionHostIdForWorktree(useAppStore.getState(), activeWorktreeId) ===
            executionHostId
        await runWithFinally(
          async () => {
            try {
              const connectionId = getConnectionId(activeWorktreeId) ?? undefined
              const dispatchRejectedField = getRuntimeFileSearchRejectedField({
                query,
                includePattern: activeSearchState?.includePattern || undefined,
                excludePattern: activeSearchState?.excludePattern || undefined
              })
              if (dispatchRejectedField) {
                if (canPublish()) {
                  updateActiveSearchState({
                    error: {
                      kind: 'input-limit',
                      message: getTextSearchTooLongMessage(dispatchRejectedField)
                    },
                    results: null,
                    resultOwner: null,
                    resultsQuery: null
                  })
                }
                return
              }
              const resultsQuery: FileSearchResultsQuery = {
                query,
                caseSensitive: activeSearchState?.caseSensitive ?? false,
                wholeWord: activeSearchState?.wholeWord ?? false,
                useRegex: activeSearchState?.useRegex ?? false
              }
              const results = await searchRuntimeFiles(
                {
                  target: runtimeTargetForOwnerEnvironment(runtimeEnvironmentId),
                  worktreeId: activeWorktreeId,
                  worktreePath,
                  connectionId
                },
                {
                  ...resultsQuery,
                  rootPath: worktreePath,
                  includePattern: activeSearchState?.includePattern || undefined,
                  excludePattern: activeSearchState?.excludePattern || undefined,
                  maxResults: SEARCH_MAX_RESULTS
                },
                controller.signal
              )
              if (canPublish()) {
                updateActiveSearchState({ results, resultOwner, resultsQuery })
              }
            } catch (err) {
              if (controller.signal.aborted) {
                return
              }
              const timedOut = err instanceof RuntimeRpcDeadlineError
              if (!timedOut) {
                console.error('Search failed:', err)
              }
              if (canPublish()) {
                updateActiveSearchState({
                  results: null,
                  resultOwner,
                  resultsQuery: null,
                  error: timedOut
                    ? { kind: 'deadline', message: getTextSearchTimeoutMessage() }
                    : (readIpcErrorDetail(err) ??
                      translate('fileSearch.failed', 'Search failed. Try again.'))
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
    [cancelPendingSearch, worktreePath, executionHostId, runtimeEnvironmentId, ownerIsTwin]
  )

  return { executeSearch, cancelPendingSearch, pendingQuery, pendingQueryRef, settledGeneration }
}
