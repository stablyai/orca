import React, {
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible'
import { getRelativePathInsideRoot, joinPath } from '@/lib/path'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useFileExplorerFolderList } from '../panel/use-file-explorer-folder-list'
import { useFileExplorerNameFilter } from '../panel/use-file-explorer-name-filter'
import { useClearNameFilterForReveal } from '../navigation/use-clear-name-filter-for-reveal'
import { useFileExplorerIgnoredPaths } from '../tree/use-file-explorer-ignored-paths'
import type { DirCache, TreeNode } from '@/lib/files/explorer/file-explorer-types'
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
import { addLinkedFolders } from './listed-folder-paths'
import { useCachedFolderPaths } from './use-cached-folder-paths'
import type { OpenExplorerSearchOptions } from '../selection/file-explorer-search-shortcut'

export type FileExplorerSearchControl = {
  clear: () => void
  open: (options?: OpenExplorerSearchOptions) => void
  refresh: () => void
}

/** Show all can list thousands of names; only the first screenful is checked against .gitignore. */
const IGNORE_CHECK_WINDOW = 50
const NO_FOLDERS: readonly string[] = []

function mergeFolderPaths(walked: readonly string[], listed: readonly string[]): readonly string[] {
  if (walked.length === 0) {
    return listed
  }
  if (listed.length === 0) {
    return walked
  }
  return [...new Set([...walked, ...listed])]
}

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
  dirCache,
  treeIgnoredSet,
  tree
}: {
  controlRef: React.Ref<FileExplorerSearchControl>
  activeWorktreeId: string | null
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
  /** Folders the tree has already listed, including ones the directory walk has not returned yet. */
  dirCache: Record<string, DirCache>
  /** Ignored paths the tree already checked, used to drop ignored cached folders. */
  treeIgnoredSet?: Set<string>
  tree: React.ReactNode
}): React.JSX.Element {
  const [initial] = useState(() => getInitialSearchDraft(activeWorktreeId))
  const [query, setQuery] = useState(initial.text)
  const [refreshNonce, setRefreshNonce] = useState(0)
  // Changes on a manual refresh, so an open search walks the folders again.
  const [folderRescan, setFolderRescan] = useState(0)
  const hasQuery = query.trim().length > 0
  const useRegex = useAppStoreKey('fileSearchStateByWorktree', (fileSearchStateByWorktree) =>
    activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId]?.useRegex : undefined
  )
  // Why: names ignore the search options, so an escaped selection (`cart\.ts`) still names its file.
  const nameQuery = useRegex ? unescapeRegex(query) : query

  const folderListing = useFileExplorerFolderList({
    enabled: hasQuery,
    worktreeId: activeWorktreeId,
    worktreePath,
    rootPath: displayRootPath ?? worktreePath,
    showDotfiles,
    hideGitIgnored: !showGitIgnoredFiles && activeRepoSupportsGit,
    rescanToken: folderRescan
  })
  // Why: a complete walk already applies the ignore rules and sees deletions, so the tree cache
  // then adds only the opened folder links the walk skips. Otherwise it fills in for the walk.
  const walkComplete = !folderListing.loading && !folderListing.truncated && !folderListing.error
  const walkRoot =
    getRelativePathInsideRoot(displayRootPath ?? worktreePath ?? '', worktreePath) ?? ''
  const hideIgnoredFolders = !showGitIgnoredFiles && activeRepoSupportsGit
  const cachedFolders = useCachedFolderPaths({
    enabled: hasQuery,
    activeWorktreeId,
    worktreePath,
    dirCache,
    treeIgnoredSet,
    hideIgnored: hideIgnoredFolders,
    linksOnly: walkComplete
  })
  const listedFolders = useMemo(() => {
    if (!hasQuery) {
      return NO_FOLDERS
    }
    return walkComplete
      ? addLinkedFolders(folderListing.paths, cachedFolders, walkRoot)
      : mergeFolderPaths(folderListing.paths, cachedFolders)
  }, [cachedFolders, folderListing.paths, hasQuery, walkComplete, walkRoot])
  const {
    nameFilterFiles,
    nameMatches,
    nameQuerySkipped,
    folderMatches,
    showingAllNames,
    showAllNameMatches,
    showingAllFolders,
    showAllFolderMatches
  } = useFileExplorerNameFilter({
    query: nameQuery,
    activeWorktreeId,
    worktreePath,
    displayRootPath,
    showDotfiles,
    listedFolders,
    // Why: legacy hosts still return ignored files; rank deeper so hiding them leaves five rows.
    remotePreviewLimit:
      !showGitIgnoredFiles && activeRepoSupportsGit ? IGNORE_CHECK_WINDOW : undefined,
    refreshNonce
  })
  const operationOwner = nameFilterFiles.operationOwner

  // Check-ignore runs over the rendered rows only, never the whole match set.
  // Bounded to the rows a user can reach soon, and stable across pauses that keep the same rows.
  const renderedNameKey = [
    ...(nameMatches?.matches.slice(0, IGNORE_CHECK_WINDOW) ?? []),
    ...(folderMatches?.matches.slice(0, IGNORE_CHECK_WINDOW) ?? [])
  ]
    .map((match) => match.relativePath)
    .join('\0')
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
  const visibleFolderMatches = useMemo(() => {
    const pending = folderListing.loading ? { total: 0, matches: [], pending: true as const } : null
    if (!folderMatches) {
      return pending
    }
    const ignoredSet = buildIgnoredSet(ignoredPaths, worktreePath)
    const matches = folderMatches.matches.map((match) =>
      isPathIgnored(ignoredSet, match.relativePath) ? { ...match, ignored: true } : match
    )
    const shown = showGitIgnoredFiles ? matches : matches.filter((match) => !match.ignored)
    // An empty half while directories are still being read is not a miss.
    if (folderListing.loading && shown.length === 0) {
      return pending
    }
    return {
      total: folderMatches.total - (matches.length - shown.length),
      matches: showingAllFolders ? shown : shown.slice(0, NAME_MATCH_PREVIEW_LIMIT),
      ...(folderListing.truncated ? { truncated: true } : {})
    }
  }, [
    folderListing.loading,
    folderListing.truncated,
    folderMatches,
    ignoredPaths,
    showGitIgnoredFiles,
    showingAllFolders,
    worktreePath
  ])

  const { open, revealFolder } = rowActions
  const handleOpenName = useCallback(
    (match: NameMatch, permanent: boolean) => {
      if (worktreePath) {
        open(toTreeNode(match, worktreePath, operationOwner), permanent)
      }
    },
    [open, operationOwner, worktreePath]
  )
  const handleRevealFolder = useCallback(
    (match: NameMatch) => {
      if (worktreePath) {
        revealFolder(joinPath(worktreePath, match.relativePath))
      }
    },
    [revealFolder, worktreePath]
  )
  const toNode = useCallback(
    (match: NameMatch) => (worktreePath ? toTreeNode(match, worktreePath, operationOwner) : null),
    [operationOwner, worktreePath]
  )

  const dismissSearch = useCallback(() => onCloseSearch(true), [onCloseSearch])
  const search = useCombinedSearch({
    activeWorktreeId,
    worktreePath,
    query,
    setQuery,
    nameMatches: visibleNameMatches,
    folderMatches: visibleFolderMatches,
    nameQuerySkipped,
    namesLoading: nameFilterFiles.loading || folderListing.loading,
    namesError: nameFilterFiles.loadError,
    onOpenName: handleOpenName,
    onShowAllNames: showAllNameMatches,
    onRevealFolder: handleRevealFolder,
    onShowAllFolders: showAllFolderMatches,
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
  const foldersLoading = folderListing.loading
  const refreshSearch = useCallback(() => {
    if (!hasQuery) {
      return
    }
    setRefreshNonce((nonce) => nonce + 1)
    // Why: a refresh during a running walk would restart it from the root and never settle.
    if (!foldersLoading) {
      setFolderRescan((count) => count + 1)
    }
    refreshTextSearch()
  }, [foldersLoading, hasQuery, refreshTextSearch])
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
