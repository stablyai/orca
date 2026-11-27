import type React from 'react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { getRuntimeFileSearchRejectedField } from '@/runtime/files/search/runtime-file-search-bounds'
import type { FileSearchWorktreeState } from '@/store/slices/editor/types/file-search-worktree-state'
import type { SearchFiltersProps } from '../content-search/SearchFilters'
import { isTextSearchQuery, useFileSearchRunner } from '../content-search/useFileSearchRunner'
import { useFileSearchScope } from '../content-search/useFileSearchScope'
import {
  COMBINED_SEARCH_LISTBOX_ID,
  createCombinedSearchRows,
  getCombinedSearchOptionId,
  type CombinedSearchRow
} from './combined-search-rows'
import type { CombinedSearchFieldState, CombinedSearchResultsState } from './combined-search-types'
import { useCombinedSearchNavigation } from './use-combined-search-navigation'
import { useCombinedSearchSeed } from './use-combined-search-seed'
import { useSearchDraftLifecycle, type InitialSearchDraft } from './use-search-draft-lifecycle'
import { isEligibleTextQuery, useCombinedTextResults } from './use-combined-text-results'
import { getCombinedSearchAnnouncement } from './combined-search-announcement'
import { useOpenSearchMatch } from './use-open-search-match'
import type { NameMatch, NameMatchResults } from './name-match-results'

const EMPTY_COLLAPSED_FILES = new Set<string>()
// Results computed under the previous options must not stay clickable while the rerun debounces.
const STALE_RESULTS = { results: null, resultOwner: null, error: null } as const

/** Text-only options and filters mean the user is searching file contents. */
function hasTextOptionIntent(state: FileSearchWorktreeState | null | undefined): boolean {
  return Boolean(
    state?.caseSensitive ||
    state?.wholeWord ||
    state?.useRegex ||
    state?.includePattern?.trim() ||
    state?.excludePattern?.trim()
  )
}

/**
 * Drives one query into the name rows (immediate) and, once the user asks for file contents, the
 * text search (debounced), with shared keyboard navigation. Typing a file name never scans contents.
 */
export function useCombinedSearch({
  activeWorktreeId,
  worktreePath,
  query,
  setQuery,
  nameMatches,
  nameQuerySkipped = false,
  namesLoading,
  namesError,
  onOpenName,
  onShowAllNames,
  initial
}: {
  activeWorktreeId: string | null
  worktreePath: string | null
  query: string
  setQuery: (query: string) => void
  nameMatches: NameMatchResults | null
  /** The name query was too large to list, so its empty result is not a miss. */
  nameQuerySkipped?: boolean
  namesLoading: boolean
  namesError: string | null
  onOpenName: (match: NameMatch, permanent: boolean) => void
  onShowAllNames: () => void
  initial: InitialSearchDraft
}): {
  clearQuery: () => void
  retireLatch: () => void
  inputRef: React.RefObject<HTMLInputElement | null>
  field: CombinedSearchFieldState
  filters: SearchFiltersProps
  results: CombinedSearchResultsState
} {
  const searchState = useAppStore((s) =>
    activeWorktreeId ? s.fileSearchStateByWorktree[activeWorktreeId] : null
  )
  const caseSensitive = searchState?.caseSensitive ?? false
  const wholeWord = searchState?.wholeWord ?? false
  const useRegex = searchState?.useRegex ?? false
  const includePattern = searchState?.includePattern ?? ''
  const excludePattern = searchState?.excludePattern ?? ''
  const collapsedFiles = searchState?.collapsedFiles ?? EMPTY_COLLAPSED_FILES
  const seedRequestId = searchState?.seedRequestId
  const focusRequestId = searchState?.focusRequestId
  const searchRevision = searchState?.searchRevision

  const updateFileSearchState = useAppStore((s) => s.updateFileSearchState)
  const toggleFileSearchCollapsedFile = useAppStore((s) => s.toggleFileSearchCollapsedFile)
  const clearFileSearch = useAppStore((s) => s.clearFileSearch)

  const inputRef = useRef<HTMLInputElement>(null)
  const includeInputRef = useRef<HTMLInputElement>(null)
  const excludeInputRef = useRef<HTMLInputElement>(null)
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
  // Explicit content intent: Search text, Shift+Enter, Find, a search seed or Find in Folder.
  const [textLatch, setTextLatchState] = useState(initial.textLatch)
  const [editGeneration, setEditGeneration] = useState(0)

  const updateActiveSearchState = useCallback(
    (updates: Partial<NonNullable<typeof searchState>>) => {
      if (activeWorktreeId) {
        updateFileSearchState(activeWorktreeId, updates)
      }
    },
    [activeWorktreeId, updateFileSearchState]
  )

  const { executeSearch, cancelPendingSearch, pendingQuery, pendingQueryRef, settledGeneration } =
    useFileSearchRunner({
      activeWorktreeId,
      worktreePath,
      updateActiveSearchState
    })

  const setLatch = useCallback((value: boolean) => {
    textLatchRef.current = value
    setTextLatchState(value)
  }, [])
  const retireLatch = useCallback(() => setLatch(false), [setLatch])
  const textIntent = textLatch || hasTextOptionIntent(searchState)

  const runTextSearch = useCallback(
    (value: string) => executeSearch(value, { allowShortQuery: value === forcedShortQuery }),
    [executeSearch, forcedShortQuery]
  )
  const isCurrentOwner = useFileSearchScope({
    activeWorktreeId,
    worktreePath,
    cancelPendingSearch,
    updateActiveSearchState
  })
  /** Results for this exact text are stored and still belong to the current owner. */
  const hasCurrentTextResults = useCallback(
    (value: string) => {
      const stored = activeWorktreeId
        ? useAppStore.getState().fileSearchStateByWorktree[activeWorktreeId]
        : undefined
      return (
        stored?.query === value &&
        stored.results !== null &&
        !stored.loading &&
        isCurrentOwner(stored.resultOwner)
      )
    },
    [activeWorktreeId, isCurrentOwner]
  )

  // Why: an option handler reads intent after its own store write; the render's value is one edit behind.
  const rerunAfterOptionWrite = useCallback(() => {
    const stored = activeWorktreeId
      ? useAppStore.getState().fileSearchStateByWorktree[activeWorktreeId]
      : undefined
    const nextIntent = textLatchRef.current || hasTextOptionIntent(stored)
    const value = liveQueryRef.current
    if (nextIntent && value.trim() && isEligibleTextQuery(value, forcedShortQuery)) {
      runTextSearch(value)
    } else {
      cancelPendingSearch()
    }
  }, [activeWorktreeId, cancelPendingSearch, forcedShortQuery, runTextSearch])

  const {
    deferredResults,
    deferredIsLive,
    deferredLagging,
    textQueryActive,
    textRows,
    textError,
    textNotice,
    textPending
  } = useCombinedTextResults({
    query,
    forcedShortQuery,
    textIntent,
    pendingQuery,
    searchState,
    collapsedFiles,
    isCurrentOwner
  })
  const hasQuery = query.trim().length > 0
  const canSearchText = isTextSearchQuery(query)
  const liveTextResult = deferredIsLive ? deferredResults.results : null

  const model = useMemo(
    () =>
      createCombinedSearchRows({
        names: nameMatches,
        nameQuerySkipped,
        textIntent: textQueryActive,
        canSearchText,
        // Gate the deferred payload on the live generation so a cleared or replaced result never lingers a frame.
        textResult: liveTextResult,
        textRows,
        textPending,
        namesError: hasQuery ? namesError : null,
        textError,
        textNotice
      }),
    [
      canSearchText,
      hasQuery,
      liveTextResult,
      nameMatches,
      nameQuerySkipped,
      namesError,
      textError,
      textNotice,
      textPending,
      textQueryActive,
      textRows
    ]
  )

  const announcement = useMemo(
    () =>
      getCombinedSearchAnnouncement({
        settledGeneration,
        textQueryActive,
        textPending,
        deferredLagging,
        deferredIsLive,
        namesSettled: nameMatches !== null || nameQuerySkipped || namesError !== null,
        model
      }),
    [
      deferredIsLive,
      deferredLagging,
      model,
      nameMatches,
      nameQuerySkipped,
      namesError,
      settledGeneration,
      textPending,
      textQueryActive
    ]
  )

  // The one clear policy: Escape, the clear button, emptying the field, Reveal and tree actions.
  const clearQuery = useCallback(() => {
    setQuery('')
    setForcedShortQuery(null)
    retireLatch()
    cancelPendingSearch()
    if (activeWorktreeId) {
      clearFileSearch(activeWorktreeId)
    }
  }, [activeWorktreeId, cancelPendingSearch, clearFileSearch, retireLatch, setQuery])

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
      // Typing a file name never scans contents; only explicit text intent does.
      if (textLatchRef.current || hasTextOptionIntent(searchState)) {
        runTextSearch(value)
      }
    },
    [clearQuery, forcedShortQuery, runTextSearch, searchState, setQuery]
  )

  // Shared by the Search text row and Shift+Enter.
  const onSearchText = useCallback(() => {
    const value = liveQueryRef.current
    if (!isTextSearchQuery(value)) {
      return
    }
    // An explicit request outlives an option that happened to start the same scan.
    setLatch(true)
    if (pendingQueryRef.current === value) {
      return
    }
    const stored = activeWorktreeId
      ? useAppStore.getState().fileSearchStateByWorktree[activeWorktreeId]
      : undefined
    // Why: an oversized input settles as a notice; retrying the same input cannot change it.
    if (
      stored &&
      stored.query === value &&
      stored.error !== null &&
      stored.error !== undefined &&
      stored.resultOwner === null &&
      stored.results === null &&
      getRuntimeFileSearchRejectedField({
        query: value,
        includePattern: stored.includePattern || undefined,
        excludePattern: stored.excludePattern || undefined
      }) !== null
    ) {
      return
    }
    runTextSearch(value)
  }, [activeWorktreeId, pendingQueryRef, runTextSearch, setLatch])

  // Leaving an empty field drops text intent; switching apps and back keeps it.
  const handleLeave = useCallback(() => {
    if (!document.hasFocus()) {
      return
    }
    if (!liveQueryRef.current.trim()) {
      retireLatch()
    }
  }, [retireLatch])

  const openMatch = useOpenSearchMatch({
    resultOwner: deferredResults.owner,
    resultQuery: deferredResults.query,
    liveQueryRef,
    isCurrentOwner
  })

  const openRow = useCallback(
    (row: CombinedSearchRow, permanent: boolean) => {
      if (row.type === 'name') {
        onOpenName(row.match, permanent)
      } else if (row.type === 'show-all') {
        onShowAllNames()
      } else if (row.type === 'search-text') {
        onSearchText()
      } else if (row.type === 'file') {
        if (activeWorktreeId) {
          toggleFileSearchCollapsedFile(activeWorktreeId, row.fileResult.filePath)
        }
      } else if (row.type === 'match') {
        openMatch(row.fileResult, row.match)
      }
    },
    [
      activeWorktreeId,
      onOpenName,
      onSearchText,
      onShowAllNames,
      openMatch,
      toggleFileSearchCollapsedFile
    ]
  )
  const { activeIndex, activateRow, handleKeyDown } = useCombinedSearchNavigation({
    query,
    editGeneration,
    model,
    namesLoading: nameMatches === null && !nameQuerySkipped && !namesError,
    inputRef,
    clearQuery,
    retireLatch,
    openRow,
    onSearchText
  })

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
    activeWorktreeId,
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
      const stored = activeWorktreeId
        ? useAppStore.getState().fileSearchStateByWorktree[activeWorktreeId]
        : undefined
      const intent = textLatchRef.current || hasTextOptionIntent(stored)
      if (intent && isEligibleTextQuery(value, forcedShortQuery) && !hasCurrentTextResults(value)) {
        runTextSearch(value)
      }
    },
    [activeWorktreeId, forcedShortQuery, hasCurrentTextResults, runTextSearch]
  )
  useSearchDraftLifecycle({
    activeWorktreeId,
    query,
    allowShortQuery: forcedShortQuery === query,
    textLatch,
    initial,
    updateActiveSearchState,
    restoreTextSearch
  })

  return {
    clearQuery,
    retireLatch,
    inputRef,
    field: {
      query,
      loading: hasQuery && (namesLoading || textPending),
      caseSensitive,
      wholeWord,
      useRegex,
      activeDescendantId:
        hasQuery && activeIndex !== -1 ? getCombinedSearchOptionId(activeIndex) : undefined,
      onQueryChange: handleQueryChange,
      onKeyDown: handleKeyDown,
      onClear: clearQuery,
      onLeave: handleLeave,
      onSearchText,
      onToggleCaseSensitive: () => {
        updateActiveSearchState({ caseSensitive: !caseSensitive, ...STALE_RESULTS })
        rerunAfterOptionWrite()
      },
      onToggleWholeWord: () => {
        updateActiveSearchState({ wholeWord: !wholeWord, ...STALE_RESULTS })
        rerunAfterOptionWrite()
      },
      onToggleRegex: () => {
        updateActiveSearchState({ useRegex: !useRegex, ...STALE_RESULTS })
        rerunAfterOptionWrite()
      }
    },
    filters: {
      includePattern,
      excludePattern,
      includeInputRef,
      excludeInputRef,
      onIncludeChange: (value: string) => {
        updateActiveSearchState({ includePattern: value, ...STALE_RESULTS })
        rerunAfterOptionWrite()
      },
      onExcludeChange: (value: string) => {
        updateActiveSearchState({ excludePattern: value, ...STALE_RESULTS })
        rerunAfterOptionWrite()
      }
    },
    results: {
      model,
      activeIndex,
      listboxId: COMBINED_SEARCH_LISTBOX_ID,
      onActivateRow: activateRow,
      announcement,
      announcementRevision: searchRevision,
      announcementWorktreeId: activeWorktreeId
    }
  }
}
