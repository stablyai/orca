import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { copyPathText } from '@/lib/clipboard/copy-path-text'
import { dirname } from '@/lib/path'
import { useAppStore } from '@/store'
import { onFileExplorerPathMove } from '@/lib/files/explorer/file-explorer-path-moves'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import { isExplorerDirectoryVisible } from '../navigation/file-explorer-display-root'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
import { rebasePathInsideRoot } from '#shared/file-access/cross-platform-path'
import {
  createEmptyFileExplorerSelection,
  createSingleFileExplorerSelection,
  formatFileExplorerPathsForClipboard,
  getFileExplorerSelectionMode,
  isFileExplorerSecondaryClick,
  updateFileExplorerSelection,
  updateFileExplorerSelectionPaths,
  type FileExplorerSelectionMode
} from './file-explorer-selection'

type UseFileExplorerSelectionResult = {
  selectedPath: string | null
  selectedPaths: Set<string>
  setSingleSelectedPath: React.Dispatch<React.SetStateAction<string | null>>
  setSelectedPaths: (paths: Set<string>) => void
  resetSelection: () => void
  selectRowWithModifiers: (
    node: TreeNode,
    event: React.MouseEvent<HTMLButtonElement>,
    onReplaceClick: (node: TreeNode) => void
  ) => void
  moveSelection: (targetPath: string, mode: FileExplorerSelectionMode) => void
  preserveSelectionForContextMenu: (node: TreeNode) => void
  copyPathsForNode: (node: TreeNode, pathKind: 'absolute' | 'relative') => void
}

export function useFileExplorerSelection(
  rowProjection: FileExplorerRowProjection,
  isMac: boolean,
  pathOwner: LocalPathOpenOwner,
  activeWorktreeId: string | null,
  displayRootPath: string | null
): UseFileExplorerSelectionResult {
  const [selectionState, setSelectionState] = useState(createEmptyFileExplorerSelection)
  const selectionStateRef = useRef(selectionState)
  const rowProjectionRef = useRef(rowProjection)
  const pathOwnerRef = useRef(pathOwner)
  selectionStateRef.current = selectionState
  rowProjectionRef.current = rowProjection
  useLayoutEffect(() => {
    pathOwnerRef.current = pathOwner
  }, [pathOwner])

  useEffect(
    () =>
      onFileExplorerPathMove(({ worktreeId, fromPath, toPath }) => {
        if (worktreeId !== activeWorktreeId) {
          return
        }
        const expanded = useAppStore.getState().expandedDirs[worktreeId] ?? new Set<string>()
        // A selected row in a closed folder is out of sight but would still be dragged along.
        const isShown = (path: string): boolean =>
          isExplorerDirectoryVisible(dirname(path), expanded, displayRootPath, displayRootPath)
        setSelectionState((prev) =>
          updateFileExplorerSelectionPaths(prev, (path) => {
            const movedPath = rebasePathInsideRoot(path, fromPath, toPath)
            return movedPath && isShown(movedPath) ? movedPath : path
          })
        )
      }),
    [activeWorktreeId, displayRootPath]
  )

  const setSingleSelectedPath = useCallback((value: React.SetStateAction<string | null>) => {
    setSelectionState((prev) => {
      if (typeof value === 'function') {
        // Apply legacy single-path cleanup across the full selection to prune stale multi-selections.
        return updateFileExplorerSelectionPaths(prev, value)
      }
      const nextPath = value
      return createSingleFileExplorerSelection(nextPath)
    })
  }, [])

  const resetSelection = useCallback(() => {
    setSelectionState(createEmptyFileExplorerSelection())
  }, [])

  const setSelectedPaths = useCallback((paths: Set<string>) => {
    setSelectionState((prev) => {
      const nextActive = paths.has(prev.activePath ?? '')
        ? prev.activePath
        : paths.size > 0
          ? [...paths][0]
          : null
      return { activePath: nextActive, anchorPath: nextActive, selectedPaths: paths }
    })
  }, [])

  const moveSelection = useCallback((targetPath: string, mode: FileExplorerSelectionMode) => {
    const orderedPaths = mode === 'replace' ? [] : rowProjectionRef.current.getOrderedPaths()
    setSelectionState((prev) => updateFileExplorerSelection(prev, orderedPaths, targetPath, mode))
  }, [])

  const selectRowWithModifiers = useCallback(
    (
      node: TreeNode,
      event: React.MouseEvent<HTMLButtonElement>,
      onReplaceClick: (node: TreeNode) => void
    ) => {
      if (isFileExplorerSecondaryClick(event, isMac)) {
        return
      }
      const selectionMode = getFileExplorerSelectionMode(
        {
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          shiftKey: event.shiftKey
        },
        isMac
      )

      if (selectionMode === 'replace') {
        onReplaceClick(node)
        return
      }

      // Build order only for modifier selection; frequent large-repo refreshes do not need it.
      const orderedPaths = rowProjectionRef.current.getOrderedPaths()
      setSelectionState((prev) =>
        updateFileExplorerSelection(prev, orderedPaths, node.path, selectionMode)
      )
    },
    [isMac]
  )

  const preserveSelectionForContextMenu = useCallback((node: TreeNode) => {
    // Preserve right-clicked multi-selections; outside targets become a single-item selection.
    setSelectionState((prev) =>
      prev.selectedPaths.has(node.path) ? prev : createSingleFileExplorerSelection(node.path)
    )
  }, [])

  const copyPathsForNode = useCallback((node: TreeNode, pathKind: 'absolute' | 'relative') => {
    const { selectedPaths } = selectionStateRef.current
    const selectedNodes = selectedPaths.has(node.path)
      ? rowProjectionRef.current.getRowsByPaths(selectedPaths)
      : []
    const actionNodes = selectedNodes.length > 0 ? selectedNodes : [node]
    void copyPathText(
      formatFileExplorerPathsForClipboard(actionNodes, pathKind, pathOwnerRef.current)
    )
  }, [])

  return {
    selectedPath: selectionState.activePath,
    selectedPaths: selectionState.selectedPaths,
    setSingleSelectedPath,
    setSelectedPaths,
    resetSelection,
    selectRowWithModifiers,
    moveSelection,
    preserveSelectionForContextMenu,
    copyPathsForNode
  }
}
