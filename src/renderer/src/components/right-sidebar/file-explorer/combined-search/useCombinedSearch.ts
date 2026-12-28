import type React from 'react'
import { useCallback, useMemo, useRef } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  COMBINED_SEARCH_LISTBOX_ID,
  createCombinedSearchRows,
  findSelectableCombinedSearchIndex,
  getCombinedSearchOptionId,
  type CombinedSearchRow
} from './combined-search-rows'
import type {
  CombinedSearchFieldState,
  CombinedSearchFilters,
  CombinedSearchResultsState
} from './combined-search-types'
import { useCombinedSearchNavigation } from './use-combined-search-navigation'
import { useCombinedSearchTextIntent } from './use-combined-search-text-intent'
import type { InitialSearchDraft } from './use-search-draft-lifecycle'
import { isEligibleTextQuery, useCombinedTextResults } from './use-combined-text-results'
import { getCombinedSearchAnnouncement } from './combined-search-announcement'
import { useOpenSearchMatch } from './use-open-search-match'
import type { NameMatch, NameMatchResults } from './name-match-results'
import { appStoreActions } from '@/store/actions'

const EMPTY_COLLAPSED_FILES = new Set<string>()
// Results computed under the previous options must not stay clickable while the rerun debounces.
const STALE_RESULTS = { results: null, resultOwner: null, error: null } as const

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
  folderMatches = null,
  nameQuerySkipped = false,
  namesLoading,
  namesError,
  onOpenName,
  onShowAllNames,
  onRevealFolder,
  onShowAllFolders,
  onDismiss,
  initial
}: {
  activeWorktreeId: string | null
  worktreePath: string | null
  query: string
  setQuery: (query: string) => void
  nameMatches: NameMatchResults | null
  folderMatches?: (NameMatchResults & { truncated?: boolean; pending?: boolean }) | null
  /** The name query was too large to list, so its empty result is not a miss. */
  nameQuerySkipped?: boolean
  /** File or folder names still load, also when partial matches already show. */
  namesLoading: boolean
  namesError: string | null
  onOpenName: (match: NameMatch, permanent: boolean) => void
  onShowAllNames: () => void
  /** Reveals and expands the folder in the tree. */
  onRevealFolder?: (match: NameMatch) => void
  onShowAllFolders?: () => void
  onDismiss?: () => void
  initial: InitialSearchDraft
}): {
  clearQuery: () => void
  retireLatch: () => void
  refreshTextSearch: () => void
  inputRef: React.RefObject<HTMLInputElement | null>
  field: CombinedSearchFieldState
  filters: CombinedSearchFilters
  results: CombinedSearchResultsState
} {
  const searchState = useAppStoreKey('fileSearchStateByWorktree', (fileSearchStateByWorktree) =>
    activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId] : null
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

  const updateFileSearchState = appStoreActions.updateFileSearchState
  const toggleFileSearchCollapsedFile = appStoreActions.toggleFileSearchCollapsedFile

  const inputRef = useRef<HTMLInputElement>(null)
  const includeInputRef = useRef<HTMLInputElement>(null)
  const excludeInputRef = useRef<HTMLInputElement>(null)
  const updateActiveSearchState = useCallback(
    (updates: Partial<NonNullable<typeof searchState>>) => {
      if (activeWorktreeId) {
        updateFileSearchState(activeWorktreeId, updates)
      }
    },
    [activeWorktreeId, updateFileSearchState]
  )

  const {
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
  } = useCombinedSearchTextIntent({
    activeWorktreeId,
    worktreePath,
    query,
    setQuery,
    inputRef,
    seedRequestId,
    focusRequestId,
    clearDraftRequestId: searchState?.clearDraftRequestId,
    initial,
    updateActiveSearchState
  })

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
    textIntent: textLatch,
    pendingQuery,
    searchState,
    collapsedFiles,
    isCurrentOwner
  })
  const hasQuery = query.trim().length > 0
  // A seeded one-character query stays retryable; typed one-character text never offers a scan.
  const canSearchText = isEligibleTextQuery(query, forcedShortQuery)
  const liveTextResult = deferredIsLive ? deferredResults.results : null

  const model = useMemo(
    () =>
      createCombinedSearchRows({
        names: nameMatches,
        folders: folderMatches,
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
      folderMatches,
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

  // Head rows come first and are few, so this stops at the first option without walking text rows.
  const hasOptions = useMemo(() => findSelectableCombinedSearchIndex(model, 0, 1) !== -1, [model])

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
      } else if (row.type === 'folder') {
        onRevealFolder?.(row.match)
      } else if (row.type === 'show-all') {
        if (row.section === 'folders') {
          onShowAllFolders?.()
        } else {
          onShowAllNames()
        }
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
      onRevealFolder,
      onSearchText,
      onShowAllFolders,
      onShowAllNames,
      openMatch,
      toggleFileSearchCollapsedFile
    ]
  )
  const { activeIndex, activateRow, handleKeyDown } = useCombinedSearchNavigation({
    query,
    canSearchText,
    editGeneration,
    model,
    namesLoading: nameMatches === null && !nameQuerySkipped && !namesError,
    inputRef,
    clearQuery,
    retireLatch,
    onDismiss,
    openRow,
    onSearchText
  })

  const refreshTextSearch = useCallback(() => {
    if (!textLatch) {
      return
    }
    updateActiveSearchState(STALE_RESULTS)
    rerunAfterOptionWrite()
  }, [rerunAfterOptionWrite, textLatch, updateActiveSearchState])

  return {
    clearQuery,
    retireLatch,
    refreshTextSearch,
    inputRef,
    field: {
      query,
      loading: hasQuery && (namesLoading || textPending),
      caseSensitive,
      wholeWord,
      useRegex,
      activeDescendantId:
        hasQuery && activeIndex !== -1 ? getCombinedSearchOptionId(activeIndex) : undefined,
      expanded: hasQuery && hasOptions,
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
      listboxId: hasOptions ? COMBINED_SEARCH_LISTBOX_ID : undefined,
      onActivateRow: activateRow,
      announcement,
      announcementRevision: searchRevision,
      announcementWorktreeId: activeWorktreeId
    }
  }
}
