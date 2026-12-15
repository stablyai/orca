import type React from 'react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import type { FileSearchWorktreeState } from '@/store/slices/editor/types/file-search-worktree-state'
import { useFileSearchRunner } from '../content-search/useFileSearchRunner'
import { useFileSearchScope } from '../content-search/useFileSearchScope'
import { useCombinedSearchSeed } from './use-combined-search-seed'
import { useSearchDraftLifecycle, type InitialSearchDraft } from './use-search-draft-lifecycle'
import { isEligibleTextQuery } from './use-combined-text-results'
import { appStoreActions } from '@/store/actions'

export function useCombinedSearchTextIntent({
  activeWorktreeId,
  searchStateKey,
  worktreePath,
  query,
  setQuery,
  inputRef,
  seedRequestId,
  focusRequestId,
  clearDraftRequestId,
  initial,
  updateActiveSearchState
}: {
  activeWorktreeId: string | null
  searchStateKey?: string | null
  worktreePath: string | null
  query: string
  setQuery: (value: string) => void
  inputRef: React.RefObject<HTMLInputElement | null>
  seedRequestId: number | undefined
  focusRequestId: number | undefined
  clearDraftRequestId: number | undefined
  initial: InitialSearchDraft
  updateActiveSearchState: (updates: Partial<FileSearchWorktreeState>) => void
}) {
  const stateKey = searchStateKey ?? activeWorktreeId
  const clearFileSearch = appStoreActions.clearFileSearch
  // The latest draft for event-time reads and activation guards that run after the render.
  const liveQueryRef = useRef(query)
  useLayoutEffect(() => {
    liveQueryRef.current = query
  })
  // Mirrors the latch synchronously so an option write in the same event reads its new value.
  const textLatchRef = useRef(initial.textLatch)

  // An explicit seed may search one character; typing never does.
  const [forcedShortQuery, setForcedShortQuery] = useState<string | null>(() =>
    initial.allowShort ? initial.text : null
  )
  // Explicit content intent: Search text, Cmd/Ctrl+Enter, Find, a search seed or Find in Folder.
  const [textLatch, setTextLatchState] = useState(initial.textLatch)
  const [editGeneration, setEditGeneration] = useState(0)

  const { executeSearch, cancelPendingSearch, pendingQuery, pendingQueryRef, settledGeneration } =
    useFileSearchRunner({
      activeWorktreeId,
      searchStateKey: stateKey,
      worktreePath,
      updateActiveSearchState
    })

  const setLatch = useCallback((value: boolean) => {
    textLatchRef.current = value
    setTextLatchState(value)
  }, [])
  const retireLatch = useCallback(() => setLatch(false), [setLatch])

  const runTextSearch = useCallback(
    (value: string) => executeSearch(value, { allowShortQuery: value === forcedShortQuery }),
    [executeSearch, forcedShortQuery]
  )
  const isCurrentOwner = useFileSearchScope({
    activeWorktreeId,
    searchStateKey: stateKey,
    worktreePath,
    cancelPendingSearch,
    updateActiveSearchState
  })
  /** Results for this exact text are stored and still belong to the current owner. */
  const hasCurrentTextResults = useCallback(
    (value: string) => {
      const stored = stateKey
        ? useAppStore.getState().fileSearchStateByWorktree[stateKey]
        : undefined
      return (
        stored?.query === value &&
        stored.results !== null &&
        !stored.loading &&
        isCurrentOwner(stored.resultOwner)
      )
    },
    [stateKey, isCurrentOwner]
  )

  const rerunAfterOptionWrite = useCallback(() => {
    const value = liveQueryRef.current
    if (textLatchRef.current && isEligibleTextQuery(value, forcedShortQuery)) {
      runTextSearch(value)
    }
  }, [forcedShortQuery, runTextSearch])

  const clearDraft = useCallback(() => {
    liveQueryRef.current = ''
    setQuery('')
    setForcedShortQuery(null)
    retireLatch()
    cancelPendingSearch()
  }, [cancelPendingSearch, retireLatch, setQuery])

  const seenClearDraft = useRef(clearDraftRequestId)
  useLayoutEffect(() => {
    if (seenClearDraft.current !== clearDraftRequestId) {
      seenClearDraft.current = clearDraftRequestId
      if (clearDraftRequestId !== undefined) {
        clearDraft()
      }
    }
  }, [clearDraft, clearDraftRequestId])

  const clearQuery = useCallback(() => {
    clearDraft()
    if (stateKey) {
      clearFileSearch(stateKey)
    }
  }, [stateKey, clearDraft, clearFileSearch])

  const handleQueryChange = useCallback(
    (value: string) => {
      setEditGeneration((generation) => generation + 1)
      // A seeded short query is admitted once; retyping it later is ordinary typing.
      if (forcedShortQuery !== null && value !== forcedShortQuery) {
        setForcedShortQuery(null)
      }
      if (!value.trim()) {
        clearQuery()
        setQuery(value)
        return
      }
      setQuery(value)
      if (textLatchRef.current) {
        retireLatch()
        cancelPendingSearch()
      }
    },
    [cancelPendingSearch, clearQuery, forcedShortQuery, retireLatch, setQuery]
  )

  // Shared by the Search text row and Cmd/Ctrl+Enter.
  const onSearchText = useCallback(() => {
    const value = liveQueryRef.current
    if (!isEligibleTextQuery(value, forcedShortQuery)) {
      return
    }
    setLatch(true)
    if (pendingQueryRef.current === value) {
      return
    }
    const stored = stateKey ? useAppStore.getState().fileSearchStateByWorktree[stateKey] : undefined
    // Why: an oversized input settles as a notice; retrying the same input cannot change it.
    if (
      stored?.query === value &&
      typeof stored.error === 'object' &&
      stored.error?.kind === 'input-limit'
    ) {
      return
    }
    runTextSearch(value)
  }, [stateKey, forcedShortQuery, pendingQueryRef, runTextSearch, setLatch])

  // Leaving an empty field drops text intent; switching apps and back keeps it.
  const handleLeave = useCallback(() => {
    if (!document.hasFocus()) {
      return
    }
    if (!liveQueryRef.current.trim()) {
      retireLatch()
    }
  }, [retireLatch])

  const applySeededQuery = useCallback(
    (seeded: string) => {
      setEditGeneration((generation) => generation + 1)
      setQuery(seeded)
      setForcedShortQuery(seeded)
      setLatch(true)
      executeSearch(seeded, { allowShortQuery: true })
    },
    [executeSearch, setLatch, setQuery]
  )
  const applyFiltersSeed = useCallback(
    (liveQuery: string) => {
      setLatch(true)
      if (liveQuery.trim() && isEligibleTextQuery(liveQuery, forcedShortQuery)) {
        runTextSearch(liveQuery)
      }
    },
    [forcedShortQuery, runTextSearch, setLatch]
  )
  const applyFocusRequest = useCallback(() => {
    setLatch(true)
    const value = liveQueryRef.current
    if (
      value.trim() &&
      isEligibleTextQuery(value, forcedShortQuery) &&
      pendingQueryRef.current !== value &&
      !hasCurrentTextResults(value)
    ) {
      runTextSearch(value)
    }
  }, [forcedShortQuery, hasCurrentTextResults, pendingQueryRef, runTextSearch, setLatch])
  useCombinedSearchSeed({
    activeWorktreeId: stateKey,
    seedRequestId,
    focusRequestId,
    query,
    inputRef,
    applySeededQuery,
    applyFiltersSeed,
    applyFocusRequest
  })

  const restoreTextSearch = useCallback(
    (value: string) => {
      if (
        textLatchRef.current &&
        isEligibleTextQuery(value, forcedShortQuery) &&
        !hasCurrentTextResults(value)
      ) {
        runTextSearch(value)
      }
    },
    [forcedShortQuery, hasCurrentTextResults, runTextSearch]
  )
  useSearchDraftLifecycle({
    activeWorktreeId: stateKey,
    query,
    allowShortQuery: forcedShortQuery === query,
    textLatch,
    initial,
    updateActiveSearchState,
    restoreTextSearch
  })

  return {
    clearQuery,
    editGeneration,
    forcedShortQuery,
    handleLeave,
    handleQueryChange,
    isCurrentOwner,
    liveQueryRef,
    onSearchText,
    pendingQuery,
    rerunAfterOptionWrite,
    retireLatch,
    settledGeneration,
    textLatch
  }
}
