import { workspaceFileRoot } from '@/lib/files/search/workspace-file-root'
import React, { useCallback, useId, useMemo, useRef, useState } from 'react'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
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
import { useFileExplorerRootNavigation } from '../navigation/use-file-explorer-root-navigation'
import { useFileExplorerScopeTransition } from '../navigation/use-file-explorer-scope-transition'
import { basename } from '@/lib/path'
import { isThreadWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import { isFolderRepo, isGitRepoKind } from '../../../../../../shared/repository/repo-kind'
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
import { useCompactFolders } from '../tree/use-compact-folders'
import { useFileExplorerManualRefresh } from './useFileExplorerManualRefresh'
import { useFileExplorerInlineInput } from '../mutations/useFileExplorerInlineInput'
import { useFileExplorerTree } from '../tree/useFileExplorerTree'
import { getFileExplorerOperationOwnerFromState } from '@/lib/files/explorer/file-explorer-operation-owner'
import {
  fileExplorerOwnerReadOnly,
  type FileExplorerOperationOwner
} from '@/lib/files/explorer/file-explorer-types'
import { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import type { OpenExplorerSearchOptions } from '../selection/file-explorer-search-shortcut'
import { useFileExplorerVisibleRowProjection } from '../tree/useFileExplorerVisibleRowProjection'
import { useFileExplorerBackgroundMenu } from './use-file-explorer-background-menu'
import { useFileExplorerTreePaneState } from '../tree/use-file-explorer-tree-pane-state'
import { useWslHostUnavailableReason } from '../../../../runtime/hosts/wsl/wsl-host-availability'
import { useWslHostReadOutage } from '../../../wsl-host-stopped/use-stopped-wsl-host'
import { EmptyFileExplorer } from './EmptyFileExplorer'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { appStoreActions } from '@/store/actions'
import { getRepoExecutionHostId, isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import { FILE_EXPLORER_FULL_ROOT } from '#shared/file-listing/file-explorer-display-root'
import { findProjectForRepo, getMainWorkspaceGitMembers } from '@/lib/workspace/project-git-members'
import { useWorkspaceMemberReason } from '@/lib/bots/use-bot-member-limit'

/** Coordinates scoped navigation while retaining the actual worktree root for file operations and runtime routing. */
function FileExplorerFiles({ owner }: { owner: FileExplorerOperationOwner }): React.JSX.Element {
  useUiLanguageRevision()
  const t = useTranslate()
  const activeWorktreeId = useAppStoreKey('activeWorktreeId')
  // An agent's folder shared with this account: browsed and opened here, never changed.
  const readOnly = fileExplorerOwnerReadOnly(owner)
  const runtimeEnvironmentId = useAppStoreFields(workspaceOwnerKeys, (s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, activeWorktreeId)
  )
  const wslHostUnavailable = useWslHostUnavailableReason(activeWorktreeId)
  const stoppedWslHost = useWslHostReadOutage(activeWorktreeId)
  const activeWorktree = useActiveWorktree()
  const activeRepo = useRepoById(activeWorktree?.repoId ?? null)
  // Why: a folder workspace has no repo row, so only the catalog owner names its SSH host.
  const openInOwner = useAppStoreFields(workspaceOwnerKeys, (s) =>
    getWorkspaceFileRevealOwner(s, activeWorktreeId, {
      connectionId: activeRepo?.connectionId,
      runtimeEnvironmentId
    })
  )
  const activeExpandedDirs = useAppStoreKey('expandedDirs', (expandedDirs) =>
    activeWorktreeId ? expandedDirs[activeWorktreeId] : undefined
  )
  const collapseAllDirs = appStoreActions.collapseAllDirs
  const activeFileId = useAppStoreKey('activeFileId')
  const rightSidebarOpen = useAppStoreKey('rightSidebarOpen')
  const showDotfiles = useAppStoreKey('showDotfilesByWorktree', (showDotfilesByWorktree) =>
    activeWorktreeId ? (showDotfilesByWorktree[activeWorktreeId] ?? true) : true
  )
  const toggleShowDotfilesForWorktree = appStoreActions.toggleShowDotfilesForWorktree

  const savedRoot = useAppStoreKey(
    'explorerDisplayRootByWorktree',
    (explorerDisplayRootByWorktree) =>
      activeWorktreeId ? explorerDisplayRootByWorktree[activeWorktreeId] : undefined
  )
  const rootOptions = useMemo(() => getExplorerDisplayRootOptions(activeWorktree), [activeWorktree])
  const rootChoice = resolveExplorerDisplayRootChoice(rootOptions, savedRoot)
  const rootNavigation = useFileExplorerRootNavigation(activeWorktreeId, rootChoice, rootOptions)
  const anchorPath = workspaceFileRoot(activeWorktree)
  const projects = useAppStoreKey('projects')
  const repositories = useAppStoreKey('repos')
  const project = useMemo(
    () => findProjectForRepo(projects, activeWorktree?.repoId, activeWorktree?.projectId),
    [activeWorktree?.projectId, activeWorktree?.repoId, projects]
  )
  // Git-backed main workspaces list their sibling checkouts on the project, not on the worktree.
  const projectGitMembers = useMemo(() => {
    if (!activeRepo || !activeWorktree?.path) {
      return null
    }
    if (activeWorktree.taskFolderRoot || !activeWorktree.isMainWorktree) {
      return null
    }
    if (!isRepoOnCatalogHost(activeRepo) || isFolderRepo(activeRepo)) {
      return null
    }
    return getMainWorkspaceGitMembers({
      project,
      repositories,
      anchorRepo: activeRepo,
      anchorPath: activeWorktree.path,
      anchorHostId: getRepoExecutionHostId(activeRepo)
    })
  }, [activeRepo, activeWorktree, project, repositories])
  // Browsing a member only scopes this explorer; the workspace, branch and terminals stay put.
  const [pickedMemberByWorktree, setPickedMemberByWorktree] = useState<Record<string, string>>({})
  const pickedMemberPath = activeWorktreeId ? pickedMemberByWorktree[activeWorktreeId] : undefined
  const selectedMember =
    projectGitMembers?.find((member) => member.checkoutPath === pickedMemberPath) ??
    projectGitMembers?.find((member) => member.checkoutPath === activeWorktree?.path) ??
    null
  const worktreePath = selectedMember?.checkoutPath ?? anchorPath
  const selectedNonAnchor =
    selectedMember && worktreePath !== activeWorktree?.path ? selectedMember : null
  // A sparse anchor's directory choice does not describe a sibling checkout.
  const displayRootPath = getExplorerDisplayRootPath(
    worktreePath,
    selectedNonAnchor ? FILE_EXPLORER_FULL_ROOT : rootChoice
  )
  const displayDepth = getExplorerDisplayDepth(worktreePath, displayRootPath)
  // Search results cover the tree; treat that like the old search view so hidden tree work pauses.
  const searchActive = useAppStoreKey('fileSearchStateByWorktree', (fileSearchStateByWorktree) =>
    activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId]?.active === true : false
  )
  const hasPendingSearchTrigger = useAppStoreKey(
    'fileSearchStateByWorktree',
    (fileSearchStateByWorktree) => {
      const state = activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId] : undefined
      return state?.seedRequestId !== undefined || state?.focusRequestId !== undefined
    }
  )
  const hasActiveSearchFilters = useAppStoreKey(
    'fileSearchStateByWorktree',
    (fileSearchStateByWorktree) => {
      const state = activeWorktreeId ? fileSearchStateByWorktree[activeWorktreeId] : undefined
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
    isLocalHost: owner.kind === 'local'
  })
  const folderName = worktreePath ? basename(worktreePath) : ''
  const threadFolder = activeWorktree && isThreadWorktree(activeWorktree) ? worktreePath : null
  const repoName = threadFolder
    ? t('startPage.noProject', 'No project')
    : (selectedNonAnchor?.displayName ?? activeRepo?.displayName ?? folderName)
  const activeRepoSupportsGit = activeRepo ? isGitRepoKind(activeRepo) : false

  const expanded = useMemo(() => activeExpandedDirs ?? new Set<string>(), [activeExpandedDirs])

  const expandedRoot =
    visibleFilesWorktreePath && displayRootPath !== worktreePath ? displayRootPath : null
  const effectiveExpanded = useExpandedDirectories(expanded, expandedRoot, worktreePath)
  const tree = useFileExplorerTree(worktreePath, effectiveExpanded, activeWorktreeId)
  const searchControlRef = useRef<FileExplorerSearchControl>(null)
  const clearSearch = useCallback(() => searchControlRef.current?.clear(), [])
  const refreshSearch = useCallback(() => searchControlRef.current?.refresh(), [])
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
  const canCollapseAll = !searchActive && expanded.size > 0
  const handleCollapseAll = useCallback(() => {
    if (!activeWorktreeId || searchActive) {
      return
    }
    collapseAllDirs(activeWorktreeId)
  }, [activeWorktreeId, collapseAllDirs, searchActive])
  const handleToggleDotfiles = useCallback(() => {
    if (activeWorktreeId) {
      toggleShowDotfilesForWorktree(activeWorktreeId)
    }
  }, [activeWorktreeId, toggleShowDotfilesForWorktree])
  const isMac = useMemo(() => navigator.userAgent.includes('Mac'), [])
  const selection = useFileExplorerSelection(
    rowProjection,
    isMac,
    openInOwner,
    activeWorktreeId,
    displayRootPath
  )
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
        <FileExplorerToolbar
          repoName={repoName}
          repoTitle={threadFolder ?? repoName}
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
          memberPicker={
            projectGitMembers
              ? {
                  members: projectGitMembers,
                  selected: selectedMember,
                  onPick: (checkoutPath) => {
                    if (activeWorktreeId) {
                      setPickedMemberByWorktree((current) => ({
                        ...current,
                        [activeWorktreeId]: checkoutPath
                      }))
                    }
                  }
                }
              : null
          }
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
          key={activeWorktreeId ?? ''}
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
  // A changed role changes the owner below.
  useWorkspaceMemberReason(useAppStoreKey('activeWorktreeId'))
  const owner = useAppStoreFields(
    workspaceOwnerKeys,
    useShallow((state) => getFileExplorerOperationOwnerFromState(state, state.activeWorktreeId))
  )
  // Different hosts can expose the same path; their explorer caches must have separate lifetimes.
  return <FileExplorerFilesMemo key={JSON.stringify(owner)} owner={owner} />
}

export default React.memo(FileExplorer)
