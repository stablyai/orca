import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { onFileExplorerPathMove } from '@/lib/files/explorer/file-explorer-path-moves'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { rebasePathInsideRoot } from '#shared/file-access/cross-platform-path'

/** Row index the selected row had before a move, until the moved row is listed or deselected. */
export function useMovedSelectionIndex(opts: {
  rowProjection: FileExplorerRowProjection
  selectedPaths: Set<string>
  selectedNode: TreeNode | null
  activeWorktreeId: string | null
}): () => number | null {
  const { rowProjection, selectedPaths, selectedNode, activeWorktreeId } = opts
  const latestRef = useRef({ rowProjection, selectedNode })
  const movedSelectionRef = useRef<{ path: string; index: number } | null>(null)
  useLayoutEffect(() => {
    latestRef.current = { rowProjection, selectedNode }
  }, [rowProjection, selectedNode])
  useLayoutEffect(() => {
    const moved = movedSelectionRef.current
    if (moved && (selectedNode || !selectedPaths.has(moved.path))) {
      movedSelectionRef.current = null
    }
  }, [selectedNode, selectedPaths])

  useEffect(
    () =>
      onFileExplorerPathMove(({ worktreeId, fromPath, toPath }) => {
        if (worktreeId !== activeWorktreeId) {
          return
        }
        const listedPath = latestRef.current.selectedNode?.path
        const movedListedPath = listedPath && rebasePathInsideRoot(listedPath, fromPath, toPath)
        if (movedListedPath) {
          const index = latestRef.current.rowProjection.getIndexByPath(listedPath)
          movedSelectionRef.current = index === null ? null : { path: movedListedPath, index }
          return
        }
        // An Undo can come before the folder is read again.
        const moved = movedSelectionRef.current
        const movedAgainPath = moved && rebasePathInsideRoot(moved.path, fromPath, toPath)
        if (movedAgainPath) {
          movedSelectionRef.current = { path: movedAgainPath, index: moved.index }
        }
      }),
    [activeWorktreeId]
  )

  return useCallback(() => movedSelectionRef.current?.index ?? null, [])
}
