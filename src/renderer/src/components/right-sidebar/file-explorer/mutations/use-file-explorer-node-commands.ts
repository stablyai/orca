import type React from 'react'
import type { RefObject } from 'react'
import { useCallback, useMemo } from 'react'
import { createNewTerminalTab } from '@/lib/workspace/tabs/terminal-tab-create'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildAddProjectFromFolderModalData,
  canShowAddAsProjectAction
} from '../navigation/file-explorer-add-project-action'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { FileExplorerSelectionMode } from '../selection/file-explorer-selection'
import { folderRelativePathToIncludeGlob } from '../content-search/file-search-include-pattern'
import type { InlineInput } from './file-explorer-inline-input-row'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { useFileDuplicate } from './useFileDuplicate'
import { useFileAddToIgnore } from './useFileAddToIgnore'
import type { IgnoreFileEntry } from './file-explorer-ignore-file'
import type { IsClickOnRowMovedByOpenedLink } from './use-opened-link-click-guard'
import { useFileExplorerKeys } from '../selection/useFileExplorerKeys'
import type { OpenExplorerSearchOptions } from '../selection/file-explorer-search-shortcut'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import { appStoreActions } from '@/store/actions'

type UseFileExplorerNodeCommandsParams = {
  activeWorktreeId: string | null
  worktreePath: string | null
  activeRepo: Repo | null
  containerRef: RefObject<HTMLDivElement | null>
  rowProjection: FileExplorerRowProjection
  rowExpandedPaths: Set<string>
  selectedPaths: Set<string>
  selectedNode: TreeNode | null
  selectRowWithModifiers: (
    node: TreeNode,
    event: React.MouseEvent<HTMLButtonElement>,
    onReplaceClick: (node: TreeNode) => void
  ) => void
  moveSelection: (targetPath: string, mode: FileExplorerSelectionMode) => void
  inlineInput: InlineInput | null
  startRename: (node: TreeNode) => void
  requestDelete: (node: TreeNode) => void
  requestDeleteAll: (nodes: TreeNode[]) => void
  refreshDir: (dirPath: string) => Promise<void>
  handleClick: (node: TreeNode) => void
  handleDoubleClick: (node: TreeNode) => void
  isClickOnRowMovedByOpenedLink: IsClickOnRowMovedByOpenedLink
  toggleDir: (worktreeId: string, dirPath: string) => void
  scrollToIndex: (index: number) => void
  onOpenSearch?: (options?: OpenExplorerSearchOptions) => void
  pathOwner: LocalPathOpenOwner
}

type UseFileExplorerNodeCommandsResult = {
  handleStartRename: (node: TreeNode) => void
  handleContextMenuDelete: (node: TreeNode) => void
  handleDuplicate: (node: TreeNode) => void
  handleAddToIgnore: (node: TreeNode, entry: IgnoreFileEntry) => void
  handleRowClick: (node: TreeNode, event: React.MouseEvent<HTMLButtonElement>) => void
  handleRowDoubleClick: (node: TreeNode) => void
  handleCollapseFolderSubtree: (node: TreeNode) => void
  handleFindInFolder: (node: TreeNode) => void
  handleAddFolderAsProject: (node: TreeNode) => void
  handleOpenInTerminal: (node: TreeNode) => void
}

export function useFileExplorerNodeCommands({
  activeWorktreeId,
  worktreePath,
  activeRepo,
  containerRef,
  rowProjection,
  rowExpandedPaths,
  selectedPaths,
  selectedNode,
  selectRowWithModifiers,
  moveSelection,
  inlineInput,
  startRename,
  requestDelete,
  requestDeleteAll,
  refreshDir,
  handleClick,
  handleDoubleClick,
  isClickOnRowMovedByOpenedLink,
  toggleDir,
  scrollToIndex,
  onOpenSearch,
  pathOwner
}: UseFileExplorerNodeCommandsParams): UseFileExplorerNodeCommandsResult {
  const collapseDirSubtree = appStoreActions.collapseDirSubtree
  const openModal = appStoreActions.openModal
  const showRightSidebarSearch = appStoreActions.showRightSidebarSearch

  const selectedNodes = useMemo(
    () => rowProjection.getRowsByPaths(selectedPaths),
    [rowProjection, selectedPaths]
  )

  // Share click activation with keyboard navigation, including symlink handling.
  const activateNode = useCallback(
    (node: TreeNode) => {
      void handleClick(node)
    },
    [handleClick]
  )
  useFileExplorerKeys({
    containerRef,
    rowProjection,
    expandedPaths: rowExpandedPaths,
    canToggleDirectories: true,
    inlineInput,
    selectedPaths,
    selectedNode,
    activateNode,
    moveSelection,
    toggleDir,
    startRename,
    requestDelete,
    requestDeleteAll,
    scrollToIndex,
    onOpenSearch,
    activeWorktreeId,
    pathOwner
  })

  // Like the Delete key, skip rows behind an outside folder link; main refuses their writes.
  const handleContextMenuDelete = useCallback(
    (node: TreeNode) => {
      if (selectedPaths.has(node.path) && selectedNodes.length > 1) {
        requestDeleteAll(selectedNodes.filter((selected) => !selected.outsideProject))
      } else {
        requestDelete(node)
      }
    },
    [selectedPaths, selectedNodes, requestDelete, requestDeleteAll]
  )

  const handleDuplicate = useFileDuplicate({ activeWorktreeId, worktreePath, refreshDir })
  const addToIgnore = useFileAddToIgnore({ activeWorktreeId, worktreePath, refreshDir })
  // Like delete: the whole multi-selection only when the context-menu target belongs to it.
  const handleAddToIgnore = useCallback(
    (node: TreeNode, entry: IgnoreFileEntry) => {
      addToIgnore(
        selectedPaths.has(node.path) && selectedNodes.length > 1
          ? selectedNodes.filter((selected) => !selected.outsideProject)
          : [node],
        entry
      )
    },
    [addToIgnore, selectedPaths, selectedNodes]
  )
  const handleRowClick = useCallback(
    (node: TreeNode, event: React.MouseEvent<HTMLButtonElement>) => {
      if (!isClickOnRowMovedByOpenedLink(node, event.detail)) {
        selectRowWithModifiers(node, event, handleClick)
      }
    },
    [handleClick, isClickOnRowMovedByOpenedLink, selectRowWithModifiers]
  )
  const handleRowDoubleClick = useCallback(
    (node: TreeNode) => {
      if (!isClickOnRowMovedByOpenedLink(node, 2)) {
        handleDoubleClick(node)
      }
    },
    [handleDoubleClick, isClickOnRowMovedByOpenedLink]
  )
  const handleCollapseFolderSubtree = useCallback(
    (node: TreeNode) => {
      if (!activeWorktreeId || !node.isDirectory) {
        return
      }
      collapseDirSubtree(activeWorktreeId, node.path)
    },
    [activeWorktreeId, collapseDirSubtree]
  )
  const handleFindInFolder = useCallback(
    (node: TreeNode) => {
      if (!activeWorktreeId || !worktreePath || !node.isDirectory) {
        return
      }
      showRightSidebarSearch({
        includePattern: folderRelativePathToIncludeGlob(node.relativePath, worktreePath)
      })
    },
    [activeWorktreeId, showRightSidebarSearch, worktreePath]
  )

  const handleAddFolderAsProject = useCallback(
    (node: TreeNode) => {
      if (!activeRepo || !canShowAddAsProjectAction(node, activeRepo)) {
        return
      }
      openModal(
        'confirm-add-project-from-folder',
        buildAddProjectFromFolderModalData(node, activeRepo)
      )
    },
    [activeRepo, openModal]
  )
  const handleOpenInTerminal = useCallback(
    (node: TreeNode) => {
      if (!activeWorktreeId || !node.isDirectory) {
        return
      }
      createNewTerminalTab(activeWorktreeId, undefined, { startupCwd: node.path })
    },
    [activeWorktreeId]
  )

  return {
    handleStartRename: startRename,
    handleContextMenuDelete,
    handleDuplicate,
    handleAddToIgnore,
    handleRowClick,
    handleRowDoubleClick,
    handleCollapseFolderSubtree,
    handleFindInFolder,
    handleAddFolderAsProject,
    handleOpenInTerminal
  }
}
