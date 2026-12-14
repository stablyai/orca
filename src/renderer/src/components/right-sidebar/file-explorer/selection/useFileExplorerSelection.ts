import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type React from 'react'
import type { TreeNode } from '../tree/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { LocalPathOpenOwner } from '@/lib/files/os-open/local-path-open-guard'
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
import { insertFileExplorerPathsInActivePane } from './file-explorer-path-insertion'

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
  insertPaths: (nodes: readonly TreeNode[], pathKind: 'absolute' | 'relative') => void
  insertPathsForNode: (node: TreeNode, pathKind: 'absolute' | 'relative') => void
}

export function useFileExplorerSelection(
  rowProjection: FileExplorerRowProjection,
  isMac: boolean,
  pathOwner: LocalPathOpenOwner,
  workspaceId: string | null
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

  const actionNodesForNode = useCallback((node: TreeNode): TreeNode[] => {
    const { selectedPaths } = selectionStateRef.current
    const selectedNodes = selectedPaths.has(node.path)
      ? rowProjectionRef.current.getRowsByPaths(selectedPaths)
      : []
    return selectedNodes.length > 0 ? selectedNodes : [node]
  }, [])

  const copyPaths = useCallback(
    (nodes: readonly TreeNode[], pathKind: 'absolute' | 'relative'): Promise<void> =>
      window.api.ui.writeClipboardText(
        formatFileExplorerPathsForClipboard(nodes, pathKind, pathOwnerRef.current)
      ),
    []
  )

  const copyPathsForNode = useCallback(
    (node: TreeNode, pathKind: 'absolute' | 'relative') => {
      void copyPaths(actionNodesForNode(node), pathKind).catch(() => {
        toast.error(
          translate(
            'fileExplorer.insertPath.copyFailed',
            'The paths could not be copied to the clipboard.'
          )
        )
      })
    },
    [actionNodesForNode, copyPaths]
  )

  const insertPaths = useCallback(
    (nodes: readonly TreeNode[], pathKind: 'absolute' | 'relative') => {
      const copyFallback = async (
        nodesToCopy: readonly TreeNode[],
        partial: boolean
      ): Promise<void> => {
        if (nodesToCopy.length === 0) {
          return
        }
        const copied = await copyPaths(nodesToCopy, pathKind).then(
          () => true,
          () => false
        )
        if (copied) {
          toast.info(
            partial
              ? translate(
                  'fileExplorer.insertPath.copiedPartialFallback',
                  'Some paths were inserted, so the remaining paths were copied instead.'
                )
              : translate(
                  'fileExplorer.insertPath.copiedFallback',
                  'The paths were copied instead.'
                )
          )
          return
        }
        toast.error(
          partial
            ? translate(
                'fileExplorer.insertPath.copyPartialFailed',
                'Some paths were inserted, but the remaining paths could not be copied to the clipboard.'
              )
            : translate(
                'fileExplorer.insertPath.copyFailed',
                'The paths could not be copied to the clipboard.'
              )
        )
      }
      if (!workspaceId) {
        void copyFallback(nodes, false)
        return
      }
      void (async () => {
        try {
          const result = await insertFileExplorerPathsInActivePane(nodes, pathKind, workspaceId)
          if (result.status === 'partial') {
            await copyFallback(nodes.slice(result.insertedCount), true)
          } else if (result.status === 'unavailable') {
            await copyFallback(nodes, false)
          }
        } catch {
          await copyFallback(nodes, false)
        }
      })()
    },
    [copyPaths, workspaceId]
  )

  const insertPathsForNode = useCallback(
    (node: TreeNode, pathKind: 'absolute' | 'relative') => {
      insertPaths(actionNodesForNode(node), pathKind)
    },
    [actionNodesForNode, insertPaths]
  )

  return {
    selectedPath: selectionState.activePath,
    selectedPaths: selectionState.selectedPaths,
    setSingleSelectedPath,
    setSelectedPaths,
    resetSelection,
    selectRowWithModifiers,
    moveSelection,
    preserveSelectionForContextMenu,
    copyPathsForNode,
    insertPaths,
    insertPathsForNode
  }
}
