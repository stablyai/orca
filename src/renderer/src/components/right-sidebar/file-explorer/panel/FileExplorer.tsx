import React, { useCallback, useMemo } from 'react'
import { useAppStore } from '@/store/index'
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
  getExplorerEffectiveExpanded
} from '../navigation/file-explorer-display-root'
import { FileExplorerScopeNotice } from './FileExplorerScopeNotice'
import { useFileExplorerRootNavigation } from '../navigation/use-file-explorer-root-navigation'
import { useFileExplorerScopeTransition } from '../navigation/use-file-explorer-scope-transition'
import { basename } from '@/lib/path'
import { cn } from '@/lib/class-names'
import { isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
import { getVisibleFileExplorerWorktreePath } from '../navigation/file-explorer-reset'
import { FileExplorerBackgroundMenu } from './FileExplorerBackgroundMenu'
import { FileExplorerFilesTreePane } from '../tree/FileExplorerFilesTreePane'
import { FileExplorerNameFilter } from './FileExplorerNameFilter'
import { FileExplorerQueryStrip } from './FileExplorerQueryStrip'
import { FileExplorerToolbar } from './FileExplorerToolbar'
import { SearchFilters } from '../content-search/SearchFilters'
import { SearchQueryRow } from '../content-search/SearchQueryRow'
import { SearchResultsPane } from '../content-search/SearchResultsPane'
import { useFileSearchPanel } from '../content-search/useFileSearchPanel'
import {
  getNameFilterCollapsedPathsAfterExpand,
  getNextNameFilterCollapsedPaths
} from '../tree/file-explorer-name-filter-projection'
import { useFileExplorerManualRefresh } from './useFileExplorerManualRefresh'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { getFileExplorerOperationOwnerFromState } from '../navigation/file-explorer-operation-owner'
import { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import { useFileExplorerVisibleRowProjection } from '../tree/useFileExplorerVisibleRowProjection'
import { useFileExplorerBackgroundMenu } from './use-file-explorer-background-menu'
import { useFileExplorerNameFilter } from './use-file-explorer-name-filter'
import { useFileExplorerTreePaneState } from '../tree/use-file-explorer-tree-pane-state'
import { useWslHostUnavailableReason } from '../../../../runtime/hosts/wsl/wsl-host-availability'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'

/** Coordinates scoped navigation while retaining the actual worktree root for file operations and runtime routing. */
function FileExplorerFiles(): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const explorerView = useAppStore((s) => s.rightSidebarExplorerView)
  const setRightSidebarExplorerView = useAppStore((s) => s.setRightSidebarExplorerView)
  const searchPanel = useFileSearchPanel(explorerView)
  const activeWorktreeId = useAppStore((s) => s.activeWorktreeId)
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
  const activeExpandedDirs = useAppStore((s) =>
    activeWorktreeId ? s.expandedDirs[activeWorktreeId] : undefined
  )
  const collapseAllDirs = useAppStore((s) => s.collapseAllDirs)
  const activeFileId = useAppStore((s) => s.activeFileId)
  const openFiles = useAppStore((s) => s.openFiles)
  const rightSidebarOpen = useAppStore((s) => s.rightSidebarOpen)
  const showDotfiles = useAppStore((s) =>
    activeWorktreeId ? (s.showDotfilesByWorktree[activeWorktreeId] ?? true) : true
  )
  const toggleShowDotfilesForWorktree = useAppStore((s) => s.toggleShowDotfilesForWorktree)

  const savedRoot = useAppStore((s) =>
    activeWorktreeId ? s.explorerDisplayRootByWorktree[activeWorktreeId] : undefined
  )
  const rootOptions = useMemo(() => getExplorerDisplayRootOptions(activeWorktree), [activeWorktree])
  const rootChoice = resolveExplorerDisplayRootChoice(rootOptions, savedRoot)
  const rootNavigation = useFileExplorerRootNavigation(activeWorktreeId, rootChoice, rootOptions)
  const worktreePath = activeWorktree?.path ?? null
  const displayRootPath = getExplorerDisplayRootPath(worktreePath, rootChoice)
  const displayDepth = getExplorerDisplayDepth(worktreePath, displayRootPath)
  const isFilesViewActive = explorerView === 'files'
  const visibleFilesWorktreePath = getVisibleFileExplorerWorktreePath({
    explorerView,
    rightSidebarOpen,
    worktreePath
  })
  const repoName = activeRepo?.displayName ?? (worktreePath ? basename(worktreePath) : '')
  const activeRepoSupportsGit = activeRepo ? isGitRepoKind(activeRepo) : false

  const expanded = useMemo(() => activeExpandedDirs ?? new Set<string>(), [activeExpandedDirs])

  const effectiveExpanded = useMemo(
    () =>
      getExplorerEffectiveExpanded(
        expanded,
        visibleFilesWorktreePath && displayRootPath !== worktreePath ? displayRootPath : null
      ),
    [expanded, visibleFilesWorktreePath, displayRootPath, worktreePath]
  )
  const tree = useFileExplorerTree(worktreePath, effectiveExpanded, activeWorktreeId)
  const {
    nameFilterQuery,
    setNameFilterQuery,
    nameFilterCollapsedPaths,
    setNameFilterCollapsedPaths,
    hasNameFilter,
    hasNameFilterQuery,
    nameFilterFiles,
    nameFilterSource,
    handleClearNameFilter
  } = useFileExplorerNameFilter({ isFilesViewActive, activeWorktreeId })

  const {
    rowProjection,
    ignoredByRelativePath,
    showGitIgnoredFiles,
    nameFilterExpandedPaths,
    toggleGitIgnoredFiles
  } = useFileExplorerVisibleRowProjection(
    activeWorktreeId,
    visibleFilesWorktreePath,
    tree.dirCache,
    expanded,
    activeRepoSupportsGit && isFilesViewActive,
    showDotfiles,
    nameFilterSource,
    hasNameFilter ? nameFilterCollapsedPaths : null,
    visibleFilesWorktreePath ? displayRootPath : null
  )
  const rowExpandedPaths = useMemo(
    () =>
      hasNameFilter
        ? nameFilterExpandedPaths
        : nameFilterExpandedPaths.size > 0
          ? new Set([...expanded, ...nameFilterExpandedPaths])
          : expanded,
    [expanded, hasNameFilter, nameFilterExpandedPaths]
  )
  const visibleRowCount = rowProjection.getVisibleCount()
  const manualRefresh = useFileExplorerManualRefresh(tree.refreshTree)
  const canCollapseAll = isFilesViewActive && !hasNameFilter && expanded.size > 0
  const handleCollapseAll = useCallback(() => {
    if (!activeWorktreeId || !isFilesViewActive || hasNameFilter) {
      return
    }
    collapseAllDirs(activeWorktreeId)
  }, [activeWorktreeId, collapseAllDirs, hasNameFilter, isFilesViewActive])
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
  const handleToggleNameFilterDir = useCallback(
    (_worktreeId: string, dirPath: string) => {
      setNameFilterCollapsedPaths((current) =>
        getNextNameFilterCollapsedPaths(current, dirPath, rowExpandedPaths.has(dirPath))
      )
    },
    [rowExpandedPaths, setNameFilterCollapsedPaths]
  )
  const handleExpandNameFilterDir = useCallback(
    (dirPath: string) => {
      setNameFilterCollapsedPaths((current) =>
        getNameFilterCollapsedPathsAfterExpand(current, dirPath)
      )
    },
    [setNameFilterCollapsedPaths]
  )
  // Keep effects above the null-path return so transient missing ownership cannot reset cache guards or SSH generations.
  const paneState = useFileExplorerTreePaneState({
    onRevealOutsideRoot: rootNavigation.revealOutsideRoot,
    activeWorktreeId,
    activeRepo,
    worktreePath,
    visibleFilesWorktreePath,
    displayRootPath,
    effectiveExpanded,
    expanded,
    activeFileId,
    openFiles,
    hasNameFilter,
    hasNameFilterQuery,
    setNameFilterQuery,
    handleToggleNameFilterDir,
    tree,
    selection,
    selectedNode,
    rowProjection,
    rowExpandedPaths,
    visibleRowCount,
    pathOwner: openInOwner
  })
  const { inlineInputState, rowScrolling } = paneState
  const startNewEntry = inlineInputState.startNew
  // New entries land in the selected directory, falling back to the displayed project root.
  const newEntryParentPath = selectedNode?.isDirectory
    ? selectedNode.path
    : (displayRootPath ?? worktreePath)
  const newEntryDepth = selectedNode?.isDirectory ? selectedNode.depth + 1 : displayDepth
  const handleNewFile = useCallback(() => {
    if (!isFilesViewActive || !newEntryParentPath) {
      return
    }
    startNewEntry('file', newEntryParentPath, newEntryDepth)
  }, [isFilesViewActive, newEntryDepth, newEntryParentPath, startNewEntry])
  const handleNewFolder = useCallback(() => {
    if (!isFilesViewActive || !newEntryParentPath) {
      return
    }
    startNewEntry('folder', newEntryParentPath, newEntryDepth)
  }, [isFilesViewActive, newEntryDepth, newEntryParentPath, startNewEntry])
  const {
    bgMenuOpen,
    setBgMenuOpen,
    bgMenuPoint,
    handleExplorerBackgroundContextMenuCapture,
    handleExplorerBackgroundDoubleClick
  } = useFileExplorerBackgroundMenu({
    worktreePath: displayRootPath,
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

  if (!worktreePath) {
    return (
      <div className="flex h-full items-center justify-center text-[11px] text-muted-foreground px-4 text-center">
        {explorerView === 'search'
          ? t('auto.components.right.sidebar.Search.98c8435e36', 'Select a workspace to search')
          : t(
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
        data-orca-explorer-shell
        data-selected-folder-relative-path={
          selectedNode?.isDirectory ? selectedNode.relativePath : undefined
        }
        className="flex min-h-0 flex-1 flex-col"
      >
        <FileExplorerToolbar
          repoName={repoName}
          worktreePath={worktreePath}
          {...getRouteForLocalPathOpenOwner(openInOwner)}
          workspaceId={activeWorktreeId}
          refresh={manualRefresh}
          canCreate={isFilesViewActive}
          onNewFile={handleNewFile}
          onNewFolder={handleNewFolder}
          canRefresh={isFilesViewActive}
          canCollapseAll={canCollapseAll}
          onCollapseAll={handleCollapseAll}
          showGitIgnoredFilesToggle={activeRepoSupportsGit}
          showGitIgnoredFiles={showGitIgnoredFiles}
          onToggleGitIgnoredFiles={toggleGitIgnoredFiles}
          showDotfiles={showDotfiles}
          onToggleDotfiles={handleToggleDotfiles}
        />
        {activeWorktree?.isSparse && (
          <FileExplorerScopeNotice
            rootSelect={
              isFilesViewActive && rootOptions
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
            searching={!isFilesViewActive}
            sparse={!!activeWorktree?.isSparse}
          />
        )}
        <FileExplorerQueryStrip view={explorerView} onSelectView={setRightSidebarExplorerView}>
          {/* Keep query rows mounted to preserve input selection when switching modes. */}
          <div className="relative min-h-8">
            <div hidden={explorerView !== 'files'}>
              <FileExplorerNameFilter
                query={nameFilterQuery}
                scopeLabel={rootOptions?.find((option) => option.value === rootChoice)?.label}
                loading={nameFilterFiles.loading}
                onQueryChange={setNameFilterQuery}
                onClear={handleClearNameFilter}
              />
            </div>
            <div hidden={explorerView !== 'search'}>
              <SearchQueryRow {...searchPanel.queryRowProps} />
            </div>
            <div hidden={explorerView !== 'search'}>
              <SearchFilters key={activeWorktreeId} {...searchPanel.filtersProps} />
            </div>
          </div>
        </FileExplorerQueryStrip>
        {/* Layer Files/Contents in one body slot to retain heavy virtualized panes at full height. */}
        <div className="relative min-h-0 flex-1 overflow-hidden">
          <FileExplorerFilesTreePane
            displayRootPath={displayRootPath}
            activeRepo={activeRepo}
            worktreePath={worktreePath}
            explorerView={explorerView}
            activeFileId={activeFileId}
            hasNameFilter={hasNameFilter}
            nameFilterSource={nameFilterSource}
            nameFilterFiles={nameFilterFiles}
            handleExpandNameFilterDir={handleExpandNameFilterDir}
            tree={tree}
            selection={selection}
            paneState={paneState}
            rowProjection={rowProjection}
            ignoredByRelativePath={ignoredByRelativePath}
            rowExpandedPaths={rowExpandedPaths}
            visibleRowCount={visibleRowCount}
            handleExplorerBackgroundContextMenuCapture={handleExplorerBackgroundContextMenuCapture}
            handleExplorerBackgroundDoubleClick={handleExplorerBackgroundDoubleClick}
            wslHostUnavailable={wslHostUnavailable}
            stoppedWslHost={stoppedWslHost}
          />
          <div
            className={cn(
              'absolute inset-0 flex min-h-0 flex-col',
              explorerView !== 'search' && 'pointer-events-none invisible'
            )}
          >
            {searchPanel.activeWorktreeId ? (
              <SearchResultsPane {...searchPanel.resultsProps} />
            ) : (
              <div className="flex h-full items-center justify-center text-xs text-muted-foreground">
                {t(
                  'auto.components.right.sidebar.Search.98c8435e36',
                  'Select a workspace to search'
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <FileExplorerBackgroundMenu
        open={bgMenuOpen}
        onOpenChange={setBgMenuOpen}
        point={bgMenuPoint}
        worktreePath={displayRootPath ?? worktreePath}
        displayDepth={displayDepth}
        onStartNew={inlineInputState.startNew}
      />
    </>
  )
}

const FileExplorerFilesMemo = React.memo(FileExplorerFiles)

function FileExplorer(): React.JSX.Element {
  const ownerKey = useAppStore((state) =>
    JSON.stringify(getFileExplorerOperationOwnerFromState(state, state.activeWorktreeId))
  )
  // Different hosts can expose the same path; their explorer caches must have separate lifetimes.
  return <FileExplorerFilesMemo key={ownerKey} />
}

export default React.memo(FileExplorer)
