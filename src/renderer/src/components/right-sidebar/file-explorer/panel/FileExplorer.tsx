import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import React, { useCallback, useMemo, useRef } from 'react'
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
  getExplorerDisplayDepth
} from '../navigation/file-explorer-display-root'
import { useExpandedDirectories } from '../navigation/use-expanded-directories'
import { FileExplorerScopeNotice } from './FileExplorerScopeNotice'
import { BotManagedFoldersSection } from './BotManagedFoldersSection'
import { useFileExplorerRootNavigation } from '../navigation/use-file-explorer-root-navigation'
import { useFileExplorerScopeTransition } from '../navigation/use-file-explorer-scope-transition'
import { useBotExplorerFolderScope } from '../navigation/use-bot-explorer-folder-scope'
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
import { FileExplorerSearchPane } from '../combined-search/FileExplorerSearchPane'
import { useFileExplorerSearchControls } from '../combined-search/use-file-explorer-search-controls'
import { useNameMatchRowActions } from '../combined-search/use-name-match-row-actions'
import { useCompactFolders } from '../tree/use-compact-folders'
import { useFileExplorerManualRefresh } from './useFileExplorerManualRefresh'
import { useFileExplorerInlineInput } from '../mutations/useFileExplorerInlineInput'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { getFileExplorerOperationOwnerFromState } from '../navigation/file-explorer-operation-owner'
import { fileExplorerOwnerReadOnly } from '../tree/file-explorer-types'
import { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import { useFileExplorerVisibleRowProjection } from '../tree/useFileExplorerVisibleRowProjection'
import { useFileExplorerBackgroundMenu } from './use-file-explorer-background-menu'
import { useFileExplorerTreePaneState } from '../tree/use-file-explorer-tree-pane-state'
import { useWslHostUnavailableReason } from '../../../../runtime/hosts/wsl/wsl-host-availability'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { EmptyFileExplorer } from './EmptyFileExplorer'
import { translate } from '@/i18n/i18n'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { appStoreActions } from '@/store/actions'

/** Coordinates scoped navigation while retaining the actual worktree root for file operations and runtime routing. */
function FileExplorerFiles(): React.JSX.Element {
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
  const collapseAllDirs = appStoreActions.collapseAllDirs
  const collapseDirSubtree = appStoreActions.collapseDirSubtree
  const activeFileId = useAppStoreKey('activeFileId')
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const showDotfiles = useAppStoreKey('showDotfilesByWorktree', (showDotfilesByWorktree) =>
    activeWorktreeId ? (showDotfilesByWorktree[activeWorktreeId] ?? true) : true
  )
  const toggleShowDotfilesForWorktree = appStoreActions.toggleShowDotfilesForWorktree

  const isLocalHost = useAppStore(
    (s) => getFileExplorerOperationOwnerFromState(s, s.activeWorktreeId).kind === 'local'
  )
  const baseWorktreePath = workspaceFileRoot(activeWorktree)
  const botFolderScope = useBotExplorerFolderScope({
    activeWorktreeId,
    baseWorktreePath,
    isLocalHost,
    readOnly,
    rightSidebarOpen
  })

  const savedRoot = useAppStoreKey(
    'explorerDisplayRootByWorktree',
    (explorerDisplayRootByWorktree) =>
      activeWorktreeId ? explorerDisplayRootByWorktree[activeWorktreeId] : undefined
  )
  const rootOptions = useMemo(() => getExplorerDisplayRootOptions(activeWorktree), [activeWorktree])
  const rootChoice = resolveExplorerDisplayRootChoice(rootOptions, savedRoot)
  const rootNavigation = useFileExplorerRootNavigation(activeWorktreeId, rootChoice, rootOptions)
  const worktreePath = botFolderScope.effectiveWorktreePath
  const displayRootPath = botFolderScope.browsingManagedFolder
    ? botFolderScope.selectedManagedFolder
    : getExplorerDisplayRootPath(worktreePath, rootChoice)
  const displayDepth = getExplorerDisplayDepth(worktreePath, displayRootPath)
  const {
    searchActive,
    hasActiveSearchFilters,
    searchOpen,
    searchRegionId,
    searchToggleRef,
    searchControlRef,
    clearSearch,
    refreshSearch,
    openSearch,
    closeSearch,
    toggleSearch
  } = useFileExplorerSearchControls(activeWorktreeId)
  const treeView = searchActive ? 'search' : 'files'
  const visibleFilesWorktreePath = getVisibleFileExplorerWorktreePath({
    explorerView: treeView,
    rightSidebarOpen,
    worktreePath
  })
  const listeningFilesWorktreePath = getListeningFileExplorerWorktreePath({
    rightSidebarOpen,
    worktreePath,
    searchActive,
    isLocalHost
  })
  const repoName = botFolderScope.showsBotManagedFolders
    ? (botFolderScope.managedFolderDisplayName ??
      translate('bots.files.botFilesTitle', 'Bot files'))
    : (activeRepo?.displayName ?? (worktreePath ? basename(worktreePath) : ''))
  const activeRepoSupportsGit =
    !botFolderScope.browsingManagedFolder && activeRepo ? isGitRepoKind(activeRepo) : false

  const expanded = useMemo(() => activeExpandedDirs ?? new Set<string>(), [activeExpandedDirs])

  const expandedRoot =
    visibleFilesWorktreePath && displayRootPath !== worktreePath ? displayRootPath : null
  const effectiveExpanded = useExpandedDirectories(expanded, expandedRoot, worktreePath)
  const tree = useFileExplorerTree(worktreePath, effectiveExpanded, activeWorktreeId)

  const [compactFolders, handleCompactFoldersChange] = useCompactFolders()
  const scrollRef = useRef<HTMLDivElement>(null)
  const inlineInputState = useFileExplorerInlineInput({
    activeWorktreeId,
    displayRootPath,
    worktreePath: visibleFilesWorktreePath,
    expanded,
    scrollRef,
    refreshDir: tree.refreshDir
  })
  const { rowProjection, ignoredByRelativePath, showGitIgnoredFiles, toggleGitIgnoredFiles } =
    useFileExplorerVisibleRowProjection(
      activeWorktreeId,
      visibleFilesWorktreePath,
      tree.shownDirCache,
      expanded,
      activeRepoSupportsGit,
      showDotfiles,
      visibleFilesWorktreePath ? displayRootPath : null,
      compactFolders,
      inlineInputState.inlineInput?.existingPath ?? inlineInputState.inlineInput?.parentPath
    )
  const visibleRowCount = rowProjection.getVisibleCount()
  const manualRefresh = useFileExplorerManualRefresh(tree.refreshTree, refreshSearch)
  const canCollapseAll = !searchActive && botFolderScope.hasExpandedInRoot(expanded)
  const handleCollapseAll = useCallback(() => {
    if (!activeWorktreeId || searchActive) {
      return
    }
    if (botFolderScope.showsBotManagedFolders && worktreePath) {
      collapseDirSubtree(activeWorktreeId, worktreePath)
      return
    }
    collapseAllDirs(activeWorktreeId)
  }, [
    activeWorktreeId,
    botFolderScope.showsBotManagedFolders,
    collapseAllDirs,
    collapseDirSubtree,
    searchActive,
    worktreePath
  ])
  const handleToggleDotfiles = useCallback(() => {
    if (activeWorktreeId) {
      toggleShowDotfilesForWorktree(activeWorktreeId)
    }
  }, [activeWorktreeId, toggleShowDotfilesForWorktree])
  const isMac = useMemo(() => navigator.userAgent.includes('Mac'), [])
  const selection = useFileExplorerSelection(rowProjection, isMac, openInOwner)
  const selectedNode = selection.selectedPath
    ? rowProjection.getRowByPath(selection.selectedPath)
    : null
  // Keep effects above the null-path return so transient missing ownership cannot reset cache guards or SSH generations.
  const paneState = useFileExplorerTreePaneState({
    scrollRef,
    inlineInputState,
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
    tree,
    selection,
    selectedNode,
    rowProjection,
    rowExpandedPaths: expanded,
    visibleRowCount,
    pathOwner: openInOwner
  })
  const { setExplorerShellRef } = paneState.rowScrolling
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
    return <EmptyFileExplorer />
  }

  return (
    <>
      <div
        ref={setExplorerShellRef}
        tabIndex={-1}
        data-orca-explorer-shell
        data-selected-folder-include-glob={
          selectedNode?.isDirectory
            ? folderRelativePathToIncludeGlob(selectedNode.relativePath, worktreePath)
            : undefined
        }
        className="flex min-h-0 flex-1 flex-col outline-none"
      >
        {botFolderScope.showsBotManagedFolders && botFolderScope.activeBot ? (
          <BotManagedFoldersSection
            bot={botFolderScope.activeBot}
            botHomePath={baseWorktreePath}
            selectedFolderPath={botFolderScope.selectedManagedFolder}
            onSelectFolderPath={botFolderScope.setSelectedManagedFolder}
          />
        ) : null}
        <FileExplorerToolbar
          repoName={repoName}
          worktreePath={worktreePath}
          {...getRouteForLocalPathOpenOwner(openInOwner)}
          workspaceId={activeWorktreeId}
          hostOnly={readOnly}
          refresh={manualRefresh}
          canCollapseAll={canCollapseAll}
          onCollapseAll={handleCollapseAll}
          showGitIgnoredFilesToggle={activeRepoSupportsGit}
          showGitIgnoredFiles={showGitIgnoredFiles}
          onToggleGitIgnoredFiles={toggleGitIgnoredFiles}
          compactFolders={compactFolders}
          onCompactFoldersChange={handleCompactFoldersChange}
          showDotfiles={showDotfiles}
          onToggleDotfiles={handleToggleDotfiles}
          searchOpen={searchOpen}
          hasActiveSearchFilters={hasActiveSearchFilters}
          searchRegionId={searchRegionId}
          searchToggleRef={searchToggleRef}
          onToggleSearch={toggleSearch}
        />
        {!botFolderScope.browsingManagedFolder && activeWorktree?.isSparse && (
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
          // Local worktrees share one owner key, so the draft is owned per worktree and active root here.
          key={`${activeWorktreeId ?? ''}::${worktreePath ?? ''}`}
          controlRef={searchControlRef}
          activeWorktreeId={activeWorktreeId}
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
              explorerView={treeView}
              activeFileId={activeFileId}
              tree={tree}
              selection={selection}
              paneState={paneState}
              rowProjection={rowProjection}
              ignoredByRelativePath={ignoredByRelativePath}
              rowExpandedPaths={expanded}
              visibleRowCount={visibleRowCount}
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

function FileExplorer({ onMount }: { onMount?: () => void }): React.JSX.Element {
  React.useLayoutEffect(() => onMount?.(), [onMount])
  const ownerKey = useAppStore((state) =>
    JSON.stringify(getFileExplorerOperationOwnerFromState(state, state.activeWorktreeId))
  )
  // Different hosts can expose the same path; their explorer caches must have separate lifetimes.
  return <FileExplorerFilesMemo key={ownerKey} />
}

export default React.memo(FileExplorer)
