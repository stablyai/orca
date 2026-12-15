import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import React, { useCallback, useId, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getWorkspaceFileRevealOwner } from '@/lib/files/os-open/reveal-in-file-manager'
import { getRouteForLocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import { useActiveWorktree } from '@/store/workspaces/selection/use-selected-worktree'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import {
  getExplorerDisplayRootOptions,
  resolveExplorerDisplayRootChoice,
  getExplorerDisplayRootPath,
  getExplorerDisplayDepth,
  getExplorerEffectiveExpanded as getEffectiveExpanded
} from '../navigation/file-explorer-display-root'
import { FileExplorerScopeNotice } from './FileExplorerScopeNotice'
import { useFileExplorerRootNavigation } from '../navigation/use-file-explorer-root-navigation'
import { useFileExplorerScopeTransition } from '../navigation/use-file-explorer-scope-transition'
import { basename } from '@/lib/path'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import {
  getListeningFileExplorerWorktreePath,
  getVisibleFileExplorerWorktreePath
} from '../navigation/file-explorer-reset'
import { FileExplorerBackgroundMenu } from './FileExplorerBackgroundMenu'
import { FileExplorerFilesTreePane } from '../tree/FileExplorerFilesTreePane'
import { FileExplorerToolbar } from './FileExplorerToolbar'
import { folderRelativePathToIncludeGlob } from '../content-search/file-search-include-pattern'
import {
  FileExplorerSearchPane,
  type FileExplorerSearchControl
} from '../combined-search/FileExplorerSearchPane'
import { useNameMatchRowActions } from '../combined-search/use-name-match-row-actions'
import { useFileExplorerManualRefresh } from './useFileExplorerManualRefresh'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { getFileExplorerOperationOwnerFromState } from '../navigation/file-explorer-operation-owner'
import {
  fileExplorerOwnerReadOnly,
  getExplorerSearchStateKey,
  type FileExplorerInstance
} from '../tree/file-explorer-types'
import { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import type { OpenExplorerSearchOptions } from '../selection/file-explorer-search-shortcut'
import { useFileExplorerVisibleRowProjection } from '../tree/useFileExplorerVisibleRowProjection'
import { useFileExplorerBackgroundMenu } from './use-file-explorer-background-menu'
import { useFileExplorerTreePaneState } from '../tree/use-file-explorer-tree-pane-state'
import { useWslHostUnavailableReason } from '../../../../runtime/hosts/wsl/wsl-host-availability'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { appStoreActions } from '@/store/actions'

type FileExplorerProps = { forceVisible?: boolean; instance?: FileExplorerInstance }

function FileExplorerFiles({
  forceVisible = false,
  instance = 'sidebar'
}: FileExplorerProps): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  // An agent's folder shared with this account: browsed and opened here, never changed.
  const readOnly = useAppStore((s) =>
    fileExplorerOwnerReadOnly(getFileExplorerOperationOwnerFromState(s, activeWorktreeId))
  )
  const runtimeEnvironmentId = useAppStore((s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, activeWorktreeId)
  )
  const wslHostUnavailable = useWslHostUnavailableReason(activeWorktreeId)
  const stoppedWslHost = useWslHostReadOutage(activeWorktreeId)
  const activeWorktree = useActiveWorktree()
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  // Why: a folder workspace has no repo row, so only the catalog owner names its SSH host.
  const openInOwner = useAppStore((s) =>
    getWorkspaceFileRevealOwner(s, activeWorktreeId, {
      connectionId: activeRepo?.connectionId,
      runtimeEnvironmentId
    })
  )
  const activeExpandedDirs = useAppStoreKey('expandedDirs', (expandedDirs) =>
    activeWorktreeId ? expandedDirs[activeWorktreeId] : undefined
  )
  const activeFileId = useAppStoreKey('activeFileId')
  // A floating-panel explorer tab is visible even while the right sidebar is closed.
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen') || forceVisible
  const showDotfiles = useAppStoreKey('showDotfilesByWorktree', (showDotfilesByWorktree) =>
    activeWorktreeId ? (showDotfilesByWorktree[activeWorktreeId] ?? true) : true
  )

  const savedRoot = useAppStoreKey(
    'explorerDisplayRootByWorktree',
    (explorerDisplayRootByWorktree) =>
      activeWorktreeId ? explorerDisplayRootByWorktree[activeWorktreeId] : undefined
  )
  const rootOptions = useMemo(() => getExplorerDisplayRootOptions(activeWorktree), [activeWorktree])
  const rootChoice = resolveExplorerDisplayRootChoice(rootOptions, savedRoot)
  const rootNavigation = useFileExplorerRootNavigation(activeWorktreeId, rootChoice, rootOptions)
  const worktreePath = workspaceFileRoot(activeWorktree)
  const displayRootPath = getExplorerDisplayRootPath(worktreePath, rootChoice)
  const displayDepth = getExplorerDisplayDepth(worktreePath, displayRootPath)
  // Sidebar and floating explorers keep separate search drafts/results for the same worktree.
  const searchStateKey = activeWorktreeId
    ? getExplorerSearchStateKey(activeWorktreeId, instance)
    : null
  // Search results cover the tree; treat that like the old search view so hidden tree work pauses.
  const searchActive = useAppStoreKey('fileSearchStateByWorktree', (fileSearchStateByWorktree) =>
    searchStateKey ? fileSearchStateByWorktree[searchStateKey]?.active === true : false
  )
  const hasPendingSearchTrigger = useAppStoreKey(
    'fileSearchStateByWorktree',
    (fileSearchStateByWorktree) => {
      const state = searchStateKey ? fileSearchStateByWorktree[searchStateKey] : undefined
      return state?.seedRequestId !== undefined || state?.focusRequestId !== undefined
    }
  )
  const hasActiveSearchFilters = useAppStoreKey(
    'fileSearchStateByWorktree',
    (fileSearchStateByWorktree) => {
      const state = searchStateKey ? fileSearchStateByWorktree[searchStateKey] : undefined
      return Boolean(state?.includePattern.trim() || state?.excludePattern.trim())
    }
  )
  const [searchOpenState, setSearchOpenState] = useState<{
    worktreeId: string | null
    open: boolean
  }>(() => ({ worktreeId: activeWorktreeId, open: searchActive || hasPendingSearchTrigger }))
  if (searchOpenState.worktreeId !== activeWorktreeId) {
    setSearchOpenState({
      worktreeId: activeWorktreeId,
      open: searchActive || hasPendingSearchTrigger
    })
  } else if (hasPendingSearchTrigger && !searchOpenState.open) {
    setSearchOpenState({ worktreeId: activeWorktreeId, open: true })
  }
  const searchOpen =
    searchOpenState.worktreeId === activeWorktreeId
      ? searchOpenState.open || hasPendingSearchTrigger
      : searchActive || hasPendingSearchTrigger
  const searchRegionId = useId()
  const searchToggleRef = useRef<HTMLButtonElement>(null)
  const visibleFilesWorktreePath = getVisibleFileExplorerWorktreePath({
    explorerView: searchActive ? 'search' : 'files',
    rightSidebarOpen,
    worktreePath
  })
  const isLocalHost = useAppStore(
    (s) => getFileExplorerOperationOwnerFromState(s, s.activeWorktreeId).kind === 'local'
  )
  const listeningFilesWorktreePath = getListeningFileExplorerWorktreePath({
    rightSidebarOpen,
    worktreePath,
    searchActive,
    isLocalHost
  })
  const activeRepoSupportsGit = activeRepo ? isGitRepoKind(activeRepo) : false

  const expanded = useMemo(() => activeExpandedDirs ?? new Set<string>(), [activeExpandedDirs])

  const expandedRoot =
    visibleFilesWorktreePath && displayRootPath !== worktreePath ? displayRootPath : null
  const effectiveExpanded = useMemo(
    () => getEffectiveExpanded(expanded, expandedRoot),
    [expanded, expandedRoot]
  )
  const tree = useFileExplorerTree(worktreePath, effectiveExpanded, activeWorktreeId)
  const searchControlRef = useRef<FileExplorerSearchControl>(null)
  const clearSearch = useCallback(() => searchControlRef.current?.clear(), [])
  const openSearch = useCallback(
    (options?: OpenExplorerSearchOptions) => {
      setSearchOpenState({ worktreeId: activeWorktreeId, open: true })
      searchControlRef.current?.open(options)
    },
    [activeWorktreeId]
  )
  const closeSearch = useCallback(
    (restoreFocus = true) => {
      setSearchOpenState({ worktreeId: activeWorktreeId, open: false })
      if (restoreFocus) {
        searchToggleRef.current?.focus({ preventScroll: true })
      }
    },
    [activeWorktreeId]
  )
  const toggleSearch = useCallback(() => {
    if (searchOpen) {
      searchControlRef.current?.clear()
      setSearchOpenState({ worktreeId: activeWorktreeId, open: false })
    } else {
      openSearch()
    }
  }, [activeWorktreeId, openSearch, searchOpen])

  const { rowProjection, ignoredByRelativePath, showGitIgnoredFiles, toggleGitIgnoredFiles } =
    useFileExplorerVisibleRowProjection(
      activeWorktreeId,
      visibleFilesWorktreePath,
      tree.dirCache,
      expanded,
      activeRepoSupportsGit,
      showDotfiles,
      visibleFilesWorktreePath ? displayRootPath : null
    )
  const manualRefresh = useFileExplorerManualRefresh(tree.refreshTree)
  const handleCollapseAll = useCallback(() => {
    if (activeWorktreeId && !searchActive) {
      appStoreActions.collapseAllDirs(activeWorktreeId)
    }
  }, [activeWorktreeId, searchActive])
  const handleToggleDotfiles = useCallback(() => {
    if (activeWorktreeId) {
      appStoreActions.toggleShowDotfilesForWorktree(activeWorktreeId)
    }
  }, [activeWorktreeId])
  const isMac = useMemo(() => navigator.userAgent.includes('Mac'), [])
  const selection = useFileExplorerSelection(rowProjection, isMac, openInOwner)
  const selectedNode = selection.selectedPath
    ? rowProjection.getRowByPath(selection.selectedPath)
    : null
  // Keep effects above the null-path return so transient missing ownership cannot reset cache guards or SSH generations.
  const paneState = useFileExplorerTreePaneState({
    onRevealOutsideRoot: rootNavigation.revealOutsideRoot,
    activeWorktreeId,
    activeRepo,
    worktreePath,
    visibleFilesWorktreePath,
    listeningFilesWorktreePath,
    displayRootPath,
    effectiveExpanded,
    expanded,
    activeFileId,
    hasNameFilterQuery: searchActive,
    clearNameFilter: clearSearch,
    onOpenSearch: openSearch,
    onFindInFolder:
      instance === 'floating' ? (p: string) => openSearch({ includePattern: p }) : undefined,
    tree,
    selection,
    selectedNode,
    rowProjection,
    rowExpandedPaths: expanded,
    visibleRowCount: rowProjection.getVisibleCount(),
    pathOwner: openInOwner
  })
  const { inlineInputState, rowScrolling } = paneState
  const {
    bgMenuOpen,
    setBgMenuOpen,
    bgMenuPoint,
    handleExplorerBackgroundContextMenuCapture,
    handleExplorerBackgroundDoubleClick
  } = useFileExplorerBackgroundMenu({
    worktreePath: readOnly ? null : displayRootPath,
    displayDepth,
    inlineInput: inlineInputState.inlineInput,
    startNew: inlineInputState.startNew
  })

  useFileExplorerScopeTransition({
    displayRootPath,
    activeWorktreeId,
    paneState,
    selection,
    setBgMenuOpen
  })

  const nameRowActions = useNameMatchRowActions({
    instance,
    activeWorktreeId,
    searchActive,
    clearSearch,
    pathOwner: openInOwner,
    displayRootPath,
    connectionId: activeRepo?.connectionId ?? null,
    runtimeDownloadContext: paneState.runtimeDownloadContext,
    deleteShortcutLabel: paneState.deletion.deleteShortcutLabel,
    canOpenInOrcaBrowser: paneState.canOpenWorkspaceFileBrowserForPath,
    openNode: paneState.handlers.handleClick,
    pinNode: paneState.handlers.handleDoubleClick,
    startNewInTree: inlineInputState.startNew,
    startRenameInTree: inlineInputState.startRename,
    duplicate: paneState.nodeCommands.handleDuplicate,
    requestDelete: paneState.deletion.requestDelete
  })

  if (!worktreePath) {
    return (
      <div className="flex h-full items-center justify-center text-[11px] text-muted-foreground px-4 text-center">
        {t(
          'auto.components.right.sidebar.FileExplorer.79b1537dd3',
          'Select a workspace to browse files'
        )}
      </div>
    )
  }

  return (
    <>
      <div
        ref={rowScrolling.setExplorerShellRef}
        tabIndex={-1}
        data-orca-explorer-shell
        data-selected-folder-include-glob={
          selectedNode?.isDirectory
            ? folderRelativePathToIncludeGlob(selectedNode.relativePath, worktreePath)
            : undefined
        }
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        <FileExplorerToolbar
          repoName={activeRepo?.displayName ?? (worktreePath ? basename(worktreePath) : '')}
          worktreePath={worktreePath}
          {...getRouteForLocalPathOpenOwner(openInOwner)}
          workspaceId={activeWorktreeId}
          hostOnly={readOnly}
          refresh={manualRefresh}
          canRefresh={!searchActive}
          canCollapseAll={!searchActive && expanded.size > 0}
          onCollapseAll={handleCollapseAll}
          showGitIgnoredFilesToggle={activeRepoSupportsGit}
          showGitIgnoredFiles={showGitIgnoredFiles}
          onToggleGitIgnoredFiles={toggleGitIgnoredFiles}
          showDotfiles={showDotfiles}
          onToggleDotfiles={handleToggleDotfiles}
          searchOpen={searchOpen}
          hasActiveSearchFilters={hasActiveSearchFilters}
          searchRegionId={searchRegionId}
          searchToggleRef={searchToggleRef}
          onToggleSearch={toggleSearch}
        />
        {activeWorktree?.isSparse && (
          <FileExplorerScopeNotice
            rootSelect={
              rootOptions
                ? {
                    options: rootOptions,
                    value: rootChoice,
                    onValueChange: rootNavigation.selectRoot,
                    disabled:
                      Boolean(paneState.dragDrop.dragSourcePath) ||
                      paneState.dragDrop.isNativeDragOver
                  }
                : null
            }
            returnRoot={rootNavigation.returnRoot}
            onSelectRoot={rootNavigation.selectRoot}
            disabled={
              Boolean(paneState.dragDrop.dragSourcePath) || paneState.dragDrop.isNativeDragOver
            }
            sparse={!!activeWorktree?.isSparse}
          />
        )}
        <FileExplorerSearchPane
          // Local worktrees share one owner key, so the draft is owned per worktree here.
          key={searchStateKey ?? ''}
          controlRef={searchControlRef}
          activeWorktreeId={activeWorktreeId}
          instance={instance}
          searchStateKey={searchStateKey}
          worktreePath={worktreePath}
          displayRootPath={displayRootPath}
          showDotfiles={showDotfiles}
          showGitIgnoredFiles={showGitIgnoredFiles}
          activeRepoSupportsGit={activeRepoSupportsGit}
          scopeLabel={rootOptions?.find((option) => option.value === rootChoice)?.label}
          searchOpen={searchOpen}
          searchRegionId={searchRegionId}
          onCloseSearch={closeSearch}
          rowActions={nameRowActions}
          tree={
            // Kept mounted under results so clearing the query restores its scroll and caches.
            <FileExplorerFilesTreePane
              displayRootPath={displayRootPath}
              activeRepo={activeRepo}
              worktreePath={worktreePath}
              explorerView={searchActive ? 'search' : 'files'}
              activeFileId={activeFileId}
              tree={tree}
              selection={selection}
              paneState={paneState}
              rowProjection={rowProjection}
              ignoredByRelativePath={ignoredByRelativePath}
              rowExpandedPaths={expanded}
              visibleRowCount={rowProjection.getVisibleCount()}
              handleExplorerBackgroundContextMenuCapture={
                handleExplorerBackgroundContextMenuCapture
              }
              handleExplorerBackgroundDoubleClick={handleExplorerBackgroundDoubleClick}
              wslHostUnavailable={wslHostUnavailable}
              stoppedWslHost={stoppedWslHost}
            />
          }
        />
      </div>

      {readOnly ? null : (
        <FileExplorerBackgroundMenu
          open={bgMenuOpen}
          onOpenChange={setBgMenuOpen}
          point={bgMenuPoint}
          worktreePath={displayRootPath ?? worktreePath}
          displayDepth={displayDepth}
          onStartNew={inlineInputState.startNew}
        />
      )}
    </>
  )
}

const FileExplorerFilesMemo = React.memo(FileExplorerFiles)

function FileExplorer({
  forceVisible = false,
  instance = 'sidebar'
}: FileExplorerProps): React.JSX.Element {
  const ownerKey = useAppStore((state) =>
    JSON.stringify(getFileExplorerOperationOwnerFromState(state, state.activeWorktreeId))
  )
  // Different hosts can expose the same path; their explorer caches must have separate lifetimes.
  return <FileExplorerFilesMemo key={ownerKey} forceVisible={forceVisible} instance={instance} />
}

export default React.memo(FileExplorer)
