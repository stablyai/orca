import type { RefObject } from 'react'
import { useCallback, useMemo } from 'react'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { getRelativePathInsideRoot } from '@/lib/path'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { Repo } from '#shared/repository/repo-types'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { FileExplorerRowProjection } from './file-explorer-row-projection'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { buildFolderStatusMap, buildStatusMap } from '#shared/git/status/git-path-decoration'
import { useWorktreeGitStatusMaps } from '@/lib/source-control/paths/use-worktree-git-status-maps'
import { useFileDeletion } from '../mutations/useFileDeletion'
import { useFileExplorerDragDrop } from '../mutations/useFileExplorerDragDrop'
import { useFileExplorerHandlers } from '../mutations/useFileExplorerHandlers'
import { useOpenedLinkClickGuard } from '../mutations/use-opened-link-click-guard'
import { useFileExplorerImport } from '../mutations/useFileExplorerImport'
import type { useFileExplorerInlineInput } from '../mutations/useFileExplorerInlineInput'
import { useFileExplorerNodeCommands } from '../mutations/use-file-explorer-node-commands'
import { useFileExplorerRowScrolling } from '../selection/use-file-explorer-row-scrolling'
import type { InnerRepoStatuses } from '#shared/git/status/inner-repo-status'
import { useFileExplorerInnerRepoStatus } from './use-file-explorer-inner-repo-status'
import { useFileExplorerLoadMore } from './use-file-explorer-load-more'
import { useFileExplorerTreeLoadEffects } from './use-file-explorer-tree-load-effects'
import { useFileExplorerWatch } from '../watching/useFileExplorerWatch'
import type { useFileExplorerSelection } from '../selection/useFileExplorerSelection'
import type { OpenExplorerSearchOptions } from '../selection/file-explorer-search-shortcut'
import type { useFileExplorerTree } from './useFileExplorerTree'
import { runtimeTargetForOwnerEnvironment } from '@/runtime/rpc/targets/runtime-client-target'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import { appStoreActions } from '@/store/actions'

type UseFileExplorerTreePaneStateParams = {
  scrollRef: RefObject<HTMLDivElement | null>
  inlineInputState: ReturnType<typeof useFileExplorerInlineInput>
  onRevealOutsideRoot?: () => void
  activeWorktreeId: string | null
  activeRepo: Repo | null
  worktreePath: string | null
  visibleFilesWorktreePath: string | null
  /** Where the watch listens: stays set while a Files search covers the tree. */
  listeningFilesWorktreePath: string | null
  displayRootPath: string | null
  effectiveExpanded: Set<string>
  expanded: Set<string>
  activeFileId: string | null
  /** Search results cover the tree. */
  hasNameFilterQuery: boolean
  clearNameFilter: () => void
  onOpenSearch?: (options?: OpenExplorerSearchOptions) => void
  tree: ReturnType<typeof useFileExplorerTree>
  selection: ReturnType<typeof useFileExplorerSelection>
  selectedNode: TreeNode | null
  rowProjection: FileExplorerRowProjection
  rowExpandedPaths: Set<string>
  visibleRowCount: number
  pathOwner: LocalPathOpenOwner
}

type UseFileExplorerTreePaneStateResult = {
  inlineInputIndex: number
  scrollRef: RefObject<HTMLDivElement | null>
  runtimeDownloadContext: RuntimeFileOperationArgs | null
  statusByRelativePath: ReturnType<typeof buildStatusMap>
  folderStatusByRelativePath: ReturnType<typeof buildFolderStatusMap>
  innerRepoStatuses: InnerRepoStatuses
  refreshInnerRepos: () => void
  deletion: ReturnType<typeof useFileDeletion>
  dragDrop: ReturnType<typeof useFileExplorerDragDrop>
  inlineInputState: ReturnType<typeof useFileExplorerInlineInput>
  rowScrolling: ReturnType<typeof useFileExplorerRowScrolling>
  handlers: ReturnType<typeof useFileExplorerHandlers>
  nodeCommands: ReturnType<typeof useFileExplorerNodeCommands>
  fileDropOwnerRef: (root: HTMLElement | null) => void
}

/** Call above FileExplorer’s null-worktree return; losing reset/SSH refs for one render would discard the returning workspace’s directory cache. */
export function useFileExplorerTreePaneState({
  inlineInputState,
  scrollRef,
  onRevealOutsideRoot,
  activeWorktreeId,
  activeRepo,
  worktreePath,
  visibleFilesWorktreePath,
  listeningFilesWorktreePath,
  displayRootPath,
  effectiveExpanded,
  expanded,
  activeFileId,
  hasNameFilterQuery,
  clearNameFilter,
  onOpenSearch,
  tree,
  selection,
  selectedNode,
  rowProjection,
  rowExpandedPaths,
  visibleRowCount,
  pathOwner
}: UseFileExplorerTreePaneStateParams): UseFileExplorerTreePaneStateResult {
  const {
    dirCache,
    setDirCache,
    loadingDirPaths,
    rootCache,
    rootError,
    loadDir,
    statPath,
    markPathAsDirectory,
    refreshTree,
    refreshDir,
    loadMoreDir,
    isDirStale,
    resetAndLoad
  } = tree
  const {
    setSingleSelectedPath,
    setSelectedPaths,
    resetSelection,
    selectRowWithModifiers,
    moveSelection,
    selectedPaths
  } = selection

  const ownerRuntimeEnvironmentId = useAppStoreFields(workspaceOwnerKeys, (s) =>
    runtimeEnvironmentIdOrLocalUnlessTwin(s, activeWorktreeId)
  )
  const toggleDir = appStoreActions.toggleDir
  const openFile = appStoreActions.openFile
  const makePreviewFilePermanent = appStoreActions.makePreviewFilePermanent
  const showGitDecorations = !activeRepo || !isFolderRepo(activeRepo)
  const { entries, ignoreCase, statusByRelativePath, folderStatusByRelativePath } =
    useWorktreeGitStatusMaps(activeWorktreeId, showGitDecorations)
  const { innerRepoStatuses, refreshInnerRepos } = useFileExplorerInnerRepoStatus({
    activeRepo,
    activeWorktreeId,
    displayRoot: displayRootPath && getRelativePathInsideRoot(displayRootPath, worktreePath),
    entries,
    expanded: rowExpandedPaths,
    ignoreCase,
    rowProjection,
    worktreePath: visibleFilesWorktreePath
  })
  const closeFile = appStoreActions.closeFile

  const runtimeDownloadContext = useMemo(
    () =>
      ownerRuntimeEnvironmentId && activeWorktreeId && worktreePath
        ? {
            target: runtimeTargetForOwnerEnvironment(ownerRuntimeEnvironmentId),
            worktreeId: activeWorktreeId,
            worktreePath,
            connectionId: activeRepo?.connectionId ?? undefined
          }
        : null,
    [activeRepo?.connectionId, ownerRuntimeEnvironmentId, activeWorktreeId, worktreePath]
  )
  const isWindows = useMemo(() => navigator.userAgent.includes('Windows'), [])

  const deletion = useFileDeletion({
    activeWorktreeId,
    closeFile,
    refreshDir,
    setSelectedPaths,
    isWindows
  })

  const dragDrop = useFileExplorerDragDrop({
    worktreePath,
    displayRootPath,
    activeWorktreeId,
    expanded,
    toggleDir,
    refreshDir,
    scrollRef,
    getOperationOwnerForPath: (path) => rowProjection.getRowByPath(path)?.operationOwner
  })

  useFileExplorerTreeLoadEffects({
    workspaceKey: activeWorktreeId,
    visibleFilesWorktreePath,
    displayRootPath,
    expanded: effectiveExpanded,
    savedExpanded: expanded,
    dirCache,
    loadingDirPaths,
    rootError:
      rootError ?? (displayRootPath ? tree.dirCache[displayRootPath]?.error : null) ?? null,
    isDirStale,
    loadDir,
    refreshReopenedDirs: tree.refreshReopenedDirs,
    refreshTree,
    resetAndLoad,
    resetSelection,
    clearNameFilter
  })

  const { inlineInput } = inlineInputState
  const inlineInputIndex = useMemo(() => {
    if (!inlineInput || inlineInput.type === 'rename') {
      return -1
    }
    return rowProjection.getCreateIndex(inlineInput.parentPath, displayRootPath)
  }, [inlineInput, rowProjection, displayRootPath])

  useFileExplorerWatch({
    worktreePath: listeningFilesWorktreePath,
    activeWorktreeId,
    reconcilePaused: listeningFilesWorktreePath !== null && visibleFilesWorktreePath === null,
    dirCache,
    setDirCache,
    expanded,
    displayRootPath:
      listeningFilesWorktreePath && displayRootPath !== worktreePath ? displayRootPath : null,
    setSelectedPath: setSingleSelectedPath,
    refreshDir,
    refreshDirGroup: tree.refreshDirGroup,
    refreshTree,
    getCacheOwner: tree.getCacheOwner,
    getLoadSession: tree.getLoadSession,
    hasUnverifiedRestore: tree.hasUnverifiedRestore,
    invalidateDirLoads: tree.invalidateDirLoads,
    markDirsStale: tree.markDirsStale,
    isDirLoadOutstanding: tree.isDirLoadOutstanding,
    isDirStale,
    subscribeRestoreSettled: tree.subscribeRestoreSettled,
    inlineInput,
    dragSourcePath: dragDrop.dragSourcePath,
    isNativeDragOver: dragDrop.isNativeDragOver,
    operationOwner: rootCache?.operationOwner
  })

  const fileDropOwnerRef = useFileExplorerImport({
    displayRootPath,
    worktreePath: visibleFilesWorktreePath,
    worktreeId: activeWorktreeId,
    refreshDir,
    setSelectedPath: setSingleSelectedPath,
    operationOwner: rootCache?.operationOwner
  })

  const rowScrolling = useFileExplorerRowScrolling({
    onRevealOutsideRoot,
    displayRootPath,
    visibleRowCount,
    inlineInputIndex,
    renamePath: inlineInput?.existingPath,
    rowProjection,
    scrollRef,
    activeWorktreeId,
    worktreePath: visibleFilesWorktreePath,
    expanded,
    dirCache,
    loadingDirPaths,
    rootCache,
    loadDir,
    loadMoreDir,
    selectedPath: selection.selectedPath,
    setSelectedPath: setSingleSelectedPath,
    activeFileId,
    hasNameFilterQuery
  })

  useFileExplorerLoadMore({
    virtualizer: rowScrolling.virtualizer,
    rowProjection,
    dirCache,
    loadingDirPaths,
    loadMoreDir
  })

  const { followOpenedLink } = rowScrolling
  const { noteOpenedLink, isClickOnRowMovedByOpenedLink } = useOpenedLinkClickGuard()
  const markOpenedLinkAsDirectory = useCallback(
    (path: string) => {
      markPathAsDirectory(path)
      followOpenedLink(path)
      noteOpenedLink(path)
    },
    [followOpenedLink, markPathAsDirectory, noteOpenedLink]
  )
  const handlers = useFileExplorerHandlers({
    activeWorktreeId,
    runtimeEnvironmentId: ownerRuntimeEnvironmentId,
    openFile,
    makePreviewFilePermanent,
    toggleDir,
    loadDir,
    statPath,
    markPathAsDirectory: markOpenedLinkAsDirectory,
    setSelectedPath: setSingleSelectedPath
  })

  const nodeCommands = useFileExplorerNodeCommands({
    activeWorktreeId,
    worktreePath,
    activeRepo,
    containerRef: rowScrolling.explorerShellRef,
    rowProjection,
    rowExpandedPaths,
    selectedPaths,
    selectedNode,
    selectRowWithModifiers,
    moveSelection,
    inlineInput,
    startRename: inlineInputState.startRename,
    requestDelete: deletion.requestDelete,
    requestDeleteAll: deletion.requestDeleteAll,
    refreshDir,
    handleClick: handlers.handleClick,
    handleDoubleClick: handlers.handleDoubleClick,
    isClickOnRowMovedByOpenedLink,
    toggleDir,
    scrollToIndex: rowScrolling.scrollToIndex,
    onOpenSearch,
    pathOwner
  })

  return {
    scrollRef,
    runtimeDownloadContext,
    statusByRelativePath,
    folderStatusByRelativePath,
    innerRepoStatuses,
    refreshInnerRepos,
    deletion,
    dragDrop,
    inlineInputState,
    inlineInputIndex,
    rowScrolling,
    handlers,
    nodeCommands,
    fileDropOwnerRef
  }
}
