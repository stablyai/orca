import type React from 'react'
import { useCallback, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  writeWorkspaceFileDragPaths,
  writeWorkspaceFileDragSourceIfResolved
} from '@/lib/files/drop/workspace-file-drag'
import { getSelectedFolderTwinHostId } from '@/lib/workspace/ownership/folder-workspace-runtime-owner'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { canDragOutFile, writeFileExplorerDragOut } from '../mutations/file-explorer-drag-out'
import { getFileExplorerOperationExecutionHostId } from '@/lib/files/explorer/file-explorer-operation-owner'
import { formatFileExplorerPathsForClipboard } from '../selection/file-explorer-selection'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { getRevealTarget } from '../navigation/file-explorer-paths'
import { appStoreActions } from '@/store/actions'

export type NameMatchRowActions = {
  open: (node: TreeNode, permanent: boolean) => void
  /** Clears the query, then reveals and expands the folder in the tree. */
  revealFolder: (path: string) => void
  copyPaths: (node: TreeNode, pathKind: 'absolute' | 'relative') => void
  startNew: (type: 'file' | 'folder', dir: string, depth: number) => void
  startRename: (node: TreeNode) => void
  duplicate: (node: TreeNode) => void
  requestDelete: (node: TreeNode) => void
  /** Stamped with the result's own workspace and listing owner, never the hidden tree's. */
  dragStart: (
    event: React.DragEvent<HTMLElement>,
    node: TreeNode,
    workspaceId: string | null
  ) => void
  deleteShortcutLabel: string
  connectionId: string | null
  runtimeDownloadContext: RuntimeFileOperationArgs | null
}

function withoutTrailingSeparators(path: string): string {
  return path.replace(/[\\/]+$/, '')
}

/** Tree actions for flat name rows; anything that edits inline first clears the query and reveals the row. */
export function useNameMatchRowActions({
  activeWorktreeId,
  searchActive,
  clearSearch,
  pathOwner,
  displayRootPath,
  connectionId,
  runtimeDownloadContext,
  deleteShortcutLabel,
  openNode,
  pinNode,
  startNewInTree,
  startRenameInTree,
  duplicate,
  requestDelete
}: {
  activeWorktreeId: string | null
  searchActive: boolean
  clearSearch: () => void
  pathOwner: LocalPathOpenOwner
  displayRootPath: string | null
  connectionId: string | null
  runtimeDownloadContext: RuntimeFileOperationArgs | null
  deleteShortcutLabel: string
  openNode: (node: TreeNode) => void
  pinNode: (node: TreeNode) => void
  startNewInTree: (type: 'file' | 'folder', dir: string, depth: number) => void
  startRenameInTree: (node: TreeNode) => void
  duplicate: (node: TreeNode) => void
  requestDelete: (node: TreeNode) => void
}): NameMatchRowActions {
  const revealInExplorer = appStoreActions.revealInExplorer
  const actionOwner = useId()
  const folderReveal = useRef<{ path: string; collapsed: string[] } | null>(null)
  const cancelTreeAction = useCallback(() => {
    const state = useAppStore.getState()
    if (state.pendingExplorerReveal?.inlineAction?.owner === actionOwner) {
      const { worktreeId, filePath } = state.pendingExplorerReveal
      const reveal = folderReveal.current
      if (reveal?.path === filePath && reveal.collapsed.length) {
        const expanded = new Set(state.expandedDirs[worktreeId])
        for (const path of reveal.collapsed) {
          expanded.delete(path)
        }
        useAppStore.setState({ expandedDirs: { ...state.expandedDirs, [worktreeId]: expanded } })
      }
      state.clearPendingExplorerReveal(state.pendingExplorerReveal)
    }
  }, [actionOwner])
  // Why: a folder twin can switch hosts without a new ID or root, and the row belongs to the old host.
  const folderHostId = useAppStoreFields(
    ['activeWorktreeId', 'activeWorkspaceExecutionHostId'],
    (s) => getSelectedFolderTwinHostId(s, activeWorktreeId)
  )
  useLayoutEffect(
    () => cancelTreeAction,
    [activeWorktreeId, displayRootPath, folderHostId, cancelTreeAction]
  )
  useLayoutEffect(() => {
    if (searchActive) {
      cancelTreeAction()
    }
  }, [cancelTreeAction, searchActive])

  const revealThen = useCallback(
    (path: string, run: (row: TreeNode) => void) => {
      if (!activeWorktreeId) {
        return
      }
      clearSearch()
      revealInExplorer(activeWorktreeId, path, { owner: actionOwner, run })
    },
    [actionOwner, activeWorktreeId, clearSearch, revealInExplorer]
  )

  const open = useCallback(
    (node: TreeNode, permanent: boolean) => {
      openNode(node)
      if (permanent) {
        pinNode(node)
      }
    },
    [openNode, pinNode]
  )
  const revealFolder = useCallback(
    (path: string) => {
      const expanded = activeWorktreeId
        ? useAppStore.getState().expandedDirs[activeWorktreeId]
        : undefined
      const ancestors = displayRootPath
        ? // Folder results never sit under node_modules, so the ignored-files setting cannot cut the path.
          getRevealTarget(displayRootPath, path, true)?.ancestorDirs
        : undefined
      folderReveal.current = {
        path,
        collapsed: ancestors?.filter((dir) => !expanded?.has(dir)) ?? []
      }
      revealThen(path, (row) => {
        folderReveal.current = null
        const worktreeId = activeWorktreeId
        if (worktreeId && !useAppStore.getState().expandedDirs[worktreeId]?.has(row.path)) {
          appStoreActions.toggleDir(worktreeId, row.path)
        }
      })
    },
    [activeWorktreeId, displayRootPath, revealThen]
  )
  const copyPaths = useCallback(
    (node: TreeNode, pathKind: 'absolute' | 'relative') => {
      // Why: the hidden tree's selection must not widen a copy from one search row.
      void window.api.ui.writeClipboardText(
        formatFileExplorerPathsForClipboard([node], pathKind, pathOwner)
      )
    },
    [pathOwner]
  )
  const startNew = useCallback(
    (type: 'file' | 'folder', dir: string, depth: number) => {
      // The display root has no row of its own, so its inline input starts as soon as the tree shows.
      if (
        displayRootPath !== null &&
        withoutTrailingSeparators(dir) === withoutTrailingSeparators(displayRootPath)
      ) {
        clearSearch()
        cancelTreeAction()
        startNewInTree(type, dir, depth)
        return
      }
      revealThen(dir, () => startNewInTree(type, dir, depth))
    },
    [cancelTreeAction, clearSearch, displayRootPath, revealThen, startNewInTree]
  )
  const startRename = useCallback(
    (node: TreeNode) => revealThen(node.path, (row) => startRenameInTree(row)),
    [revealThen, startRenameInTree]
  )
  const dragStart = useCallback(
    (event: React.DragEvent<HTMLElement>, node: TreeNode, workspaceId: string | null) => {
      writeWorkspaceFileDragPaths(event.dataTransfer, [node.path])
      const owner = node.operationOwner
      writeWorkspaceFileDragSourceIfResolved(
        event.dataTransfer,
        workspaceId,
        getFileExplorerOperationExecutionHostId(owner),
        owner?.kind === 'runtime' ? owner.environmentId : undefined
      )
      if (canDragOutFile(node, 1)) {
        writeFileExplorerDragOut(event.dataTransfer, node)
      }
      event.dataTransfer.effectAllowed = 'copyMove'
    },
    []
  )

  return useMemo(
    () => ({
      open,
      revealFolder,
      copyPaths,
      startNew,
      startRename,
      duplicate,
      requestDelete,
      dragStart,
      deleteShortcutLabel,
      connectionId,
      runtimeDownloadContext
    }),
    [
      connectionId,
      copyPaths,
      deleteShortcutLabel,
      dragStart,
      duplicate,
      open,
      requestDelete,
      revealFolder,
      runtimeDownloadContext,
      startNew,
      startRename
    ]
  )
}
