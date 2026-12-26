import type React from 'react'
import { useCallback, useId, useLayoutEffect, useMemo } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import {
  writeWorkspaceFileDragPaths,
  writeWorkspaceFileDragSourceIfResolved
} from '@/lib/files/drop/workspace-file-drag'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { canDragOutFile, writeFileExplorerDragOut } from '../mutations/file-explorer-drag-out'
import { getFileExplorerOperationExecutionHostId } from '@/lib/files/explorer/file-explorer-operation-owner'
import { formatFileExplorerPathsForClipboard } from '../selection/file-explorer-selection'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { appStoreActions } from '@/store/actions'
import {
  createFileExplorerExclusionMatcher,
  isFileExplorerPathExcluded
} from '../tree/file-explorer-exclusions'

export type NameMatchRowActions = {
  open: (node: TreeNode, permanent: boolean) => void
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
  worktreePath,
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
  worktreePath: string | null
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
  const cancelTreeAction = useCallback(() => {
    const state = useAppStore.getState()
    if (state.pendingExplorerReveal?.inlineAction?.owner === actionOwner) {
      state.clearPendingExplorerReveal(state.pendingExplorerReveal)
    }
  }, [actionOwner])
  useLayoutEffect(() => cancelTreeAction, [activeWorktreeId, displayRootPath, cancelTreeAction])
  useLayoutEffect(() => {
    if (searchActive) {
      cancelTreeAction()
    }
  }, [cancelTreeAction, searchActive])

  const prepareInlineAction = useCallback(
    (path: string) => {
      const patterns = useAppStore.getState().settings?.fileExplorerExcludePatterns
      if (worktreePath && patterns) {
        const isExcluded = createFileExplorerExclusionMatcher(patterns, worktreePath)
        if (isFileExplorerPathExcluded(path, worktreePath, isExcluded)) {
          toast.error(
            translate(
              'fileExplorer.search.hiddenInlineTarget',
              'A file tree pattern hides this path. Edit the pattern in Settings › Appearance to continue.'
            )
          )
          return false
        }
      }
      clearSearch()
      return true
    },
    [clearSearch, worktreePath]
  )

  const revealThen = useCallback(
    (path: string, run: (row: TreeNode) => void) => {
      if (!activeWorktreeId || !prepareInlineAction(path)) {
        return
      }
      revealInExplorer(activeWorktreeId, path, { owner: actionOwner, run })
    },
    [actionOwner, activeWorktreeId, prepareInlineAction, revealInExplorer]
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
        if (!prepareInlineAction(dir)) {
          return
        }
        cancelTreeAction()
        startNewInTree(type, dir, depth)
        return
      }
      revealThen(dir, () => startNewInTree(type, dir, depth))
    },
    [cancelTreeAction, displayRootPath, prepareInlineAction, revealThen, startNewInTree]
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
      runtimeDownloadContext,
      startNew,
      startRename
    ]
  )
}
