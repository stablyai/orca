import React, {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { joinPath } from '@/lib/path'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useFileExplorerNameFilter } from '../panel/use-file-explorer-name-filter'
import { useClearNameFilterForReveal } from '../navigation/use-clear-name-filter-for-reveal'
import { useFileExplorerIgnoredPaths } from '../tree/use-file-explorer-ignored-paths'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { unescapeRegex } from '../../../../../../shared/text/regex-escaping'
import {
  buildIgnoredSet,
  isPathIgnored
} from '../../../../../../shared/git/status/git-path-decoration'
import { CombinedSearchStrip } from './CombinedSearchStrip'
import { CombinedSearchResults } from './CombinedSearchResults'
import { useCombinedSearch } from './useCombinedSearch'
import { getInitialSearchDraft } from './use-search-draft-lifecycle'
import {
  NAME_MATCH_PREVIEW_LIMIT,
  type NameMatch,
  type NameMatchResults
} from './name-match-results'
import type { NameMatchRowActions } from './use-name-match-row-actions'
import type { OpenExplorerSearchOptions } from '../selection/file-explorer-search-shortcut'

export type FileExplorerSearchControl = {
  clear: () => void
  open: (options?: OpenExplorerSearchOptions) => void
  refresh: () => void
}

/** Show all can list thousands of names; only the first screenful is checked against .gitignore. */
const IGNORE_CHECK_WINDOW = 50

function toTreeNode(
  match: NameMatch,
  worktreePath: string,
  operationOwner: TreeNode['operationOwner']
): TreeNode {
  return {
    name: match.name,
    path: joinPath(worktreePath, match.relativePath),
    relativePath: match.relativePath,
    isDirectory: false,
    depth: match.relativePath.split('/').length - 1,
    operationOwner
  }
}

/** Owns the query so a keystroke re-renders only the search field and results, never the tree beneath. */
export const FileExplorerSearchPane = React.memo(function FileExplorerSearchPane({
  controlRef,
  activeWorktreeId,
  placementWorkspaceId,
  worktreePath,
  displayRootPath,
  showDotfiles,
  showGitIgnoredFiles,
  activeRepoSupportsGit,
  scopeLabel,
  searchOpen,
  searchRegionId,
  onCloseSearch,
  rowActions,
  tree
}: {
  controlRef: React.Ref<FileExplorerSearchControl>
  activeWorktreeId: string | null
  placementWorkspaceId?: string
  worktreePath: string | null
  displayRootPath: string | null
  showDotfiles: boolean
  showGitIgnoredFiles: boolean
  activeRepoSupportsGit: boolean
  scopeLabel?: string
  searchOpen: boolean
  searchRegionId?: string
  onCloseSearch: (restoreFocus?: boolean) => void
  rowActions: NameMatchRowActions
  tree: React.ReactNode
}): React.JSX.Element {
  const [initial] = useState(() => getInitialSearchDraft(activeWorktreeId))
  const [query, setQuery] = useState(initial.text)
  const [refreshNonce, setRefreshNonce] = useState(0)
  const hasQuery = query.trim().length > 0
  const useRegex = useAppStoreKey('fileSearchStateByWorktree', (fileSearchStateByWorktree) =>
    activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId]?.useRegex : undefined
  )
  // Why: names ignore the search options, so an escaped selection (`cart\.ts`) still names its file.
  const nameQuery = useRegex ? unescapeRegex(query) : query

  const { nameFilterFiles, nameMatches, nameQuerySkipped, showingAllNames, showAllNameMatches } =
    useFileExplorerNameFilter({
      query: nameQuery,
      activeWorktreeId,
      worktreePath,
      displayRootPath,
      showDotfiles,
      // Why: legacy hosts still return ignored files; rank deeper so hiding them leaves five rows.
      remotePreviewLimit:
        !showGitIgnoredFiles && activeRepoSupportsGit ? IGNORE_CHECK_WINDOW : undefined,
      refreshNonce
    })
  const operationOwner = nameFilterFiles.operationOwner

  // Check-ignore runs over the rendered rows only, never the whole match set.
  // Bounded to the rows a user can reach soon, and stable across pauses that keep the same rows.
  const renderedNameKey =
    nameMatches?.matches
      .slice(0, IGNORE_CHECK_WINDOW)
      .map((match) => match.relativePath)
      .join('\0') ?? ''
  const renderedNamePaths = useMemo(
    () => (renderedNameKey ? renderedNameKey.split('\0') : []),
    [renderedNameKey]
  )
  const ignoredPaths = useFileExplorerIgnoredPaths({
    activeWorktreeId,
    canLoadIgnoredPaths: activeRepoSupportsGit && renderedNamePaths.length > 0,
    relativePaths: renderedNamePaths,
    shouldDebounceIgnoredQuery: true,
    worktreePath
  })
  const visibleNameMatches = useMemo((): (NameMatchResults & { truncated?: boolean }) | null => {
    if (!nameMatches) {
      return null
    }
    const ignoredSet = buildIgnoredSet(ignoredPaths, worktreePath)
    const matches = nameMatches.matches.map((match) =>
      isPathIgnored(ignoredSet, match.relativePath) ? { ...match, ignored: true } : match
    )
    // Why: legacy runtimes ignore includeIgnored, so hidden ignored files can still arrive here.
    const shown = showGitIgnoredFiles ? matches : matches.filter((match) => !match.ignored)
    return {
      total: nameMatches.total - (matches.length - shown.length),
      matches: showingAllNames ? shown : shown.slice(0, NAME_MATCH_PREVIEW_LIMIT),
      truncated: nameFilterFiles.truncated === true
    }
  }, [
    ignoredPaths,
    nameFilterFiles.truncated,
    nameMatches,
    showGitIgnoredFiles,
    showingAllNames,
    worktreePath
  ])

  const { open } = rowActions
  const handleOpenName = useCallback(
    (match: NameMatch, permanent: boolean) => {
      if (worktreePath) {
        open(toTreeNode(match, worktreePath, operationOwner), permanent)
      }
    },
    [open, operationOwner, worktreePath]
  )
  const toNode = useCallback(
    (match: NameMatch) => (worktreePath ? toTreeNode(match, worktreePath, operationOwner) : null),
    [operationOwner, worktreePath]
  )

  const dismissSearch = useCallback(() => onCloseSearch(true), [onCloseSearch])
  const search = useCombinedSearch({
    activeWorktreeId,
    placementWorkspaceId,
    worktreePath,
    query,
    setQuery,
    nameMatches: visibleNameMatches,
    nameQuerySkipped,
    namesLoading: nameFilterFiles.loading,
    namesError: nameFilterFiles.loadError,
    onOpenName: handleOpenName,
    onShowAllNames: showAllNameMatches,
    onDismiss: dismissSearch,
    initial
  })
  const { clearQuery, retireLatch, refreshTextSearch, inputRef, field } = search
  const { onQueryChange } = field
  const pendingFocusRef = useRef<'focus' | 'select' | 'caret-end' | null>(null)
  const focusSearchInput = useCallback(
    (mode: 'focus' | 'select' | 'caret-end') => {
      const el = inputRef.current
      if (!el) {
        return false
      }
      el.focus({ preventScroll: true })
      if (mode === 'select') {
        el.select()
      } else if (mode === 'caret-end') {
        el.setSelectionRange(el.value.length, el.value.length)
      }
      return true
    },
    [inputRef]
  )
  useLayoutEffect(() => {
    if (!searchOpen || pendingFocusRef.current === null) {
      return
    }
    const mode = pendingFocusRef.current
    if (focusSearchInput(mode)) {
      pendingFocusRef.current = null
    }
  }, [focusSearchInput, query, searchOpen])
  const openSearch = useCallback(
    (options?: OpenExplorerSearchOptions) => {
      const seed = typeof options === 'string' ? options : undefined
      const mode =
        seed !== undefined
          ? 'caret-end'
          : typeof options === 'object' && options?.select
            ? 'select'
            : 'focus'
      if (seed !== undefined) {
        onQueryChange(seed)
      }
      pendingFocusRef.current = mode
      if (searchOpen && seed === undefined && focusSearchInput(mode)) {
        pendingFocusRef.current = null
      }
    },
    [focusSearchInput, onQueryChange, searchOpen]
  )
  // A row menu or press leaves focus on the page or the explorer shell, so hand it back to the field.
  const restoreFieldFocus = useCallback(() => {
    requestAnimationFrame(() => {
      const focused = document.activeElement
      if (focused === null || focused.contains(inputRef.current)) {
        inputRef.current?.focus()
      }
    })
  }, [inputRef])
  const refreshSearch = useCallback(() => {
    if (!hasQuery) {
      return
    }
    setRefreshNonce((nonce) => nonce + 1)
    refreshTextSearch()
  }, [hasQuery, refreshTextSearch])
  useImperativeHandle(
    controlRef,
    () => ({ clear: clearQuery, open: openSearch, refresh: refreshSearch }),
    [clearQuery, openSearch, refreshSearch]
  )
  const clearAndCloseForReveal = useCallback(() => {
    clearQuery()
    onCloseSearch(false)
  }, [clearQuery, onCloseSearch])
  useClearNameFilterForReveal({
    activeWorktreeId,
    hasQuery,
    clearQuery: clearAndCloseForReveal,
    retireLatch
  })

  return (
    <>
      <Collapsible open={searchOpen}>
        <CollapsibleContent id={searchRegionId} animation="height">
          <CombinedSearchStrip
            inputRef={search.inputRef}
            field={search.field}
            filters={search.filters}
            worktreeId={activeWorktreeId}
            onClose={dismissSearch}
          />
        </CollapsibleContent>
      </Collapsible>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <div className="h-full" inert={hasQuery}>
          {tree}
        </div>
        {hasQuery ? (
          <div
            className="absolute inset-0 flex min-h-0 flex-col bg-sidebar"
            data-ignore-file-explorer-keys="true"
          >
            <CombinedSearchResults
              {...search.results}
              scopeLabel={scopeLabel}
              query={query}
              nameQuery={nameQuery}
              rowActions={rowActions}
              toNode={toNode}
              workspaceId={activeWorktreeId}
              onFocusLost={restoreFieldFocus}
            />
          </div>
        ) : null}
      </div>
    </>
  )
})
