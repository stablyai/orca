import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import { createFileExplorerRowFocusController } from './file-explorer-keyboard-navigation'

/** Wraps a delete so the row that takes the place of the deleted ones gets the keyboard. */
export function useDeletedRowFocus({
  containerRef,
  rowProjection,
  activeWorktreeId,
  scrollToIndex,
  requestDeleteAll
}: {
  containerRef: RefObject<HTMLDivElement | null>
  rowProjection: FileExplorerRowProjection
  activeWorktreeId: string | null
  scrollToIndex: (index: number) => void
  requestDeleteAll: (nodes: TreeNode[]) => void
}): (nodes: TreeNode[]) => void {
  const deletingRef = useRef<{ worktreeId: string | null; paths: string[]; index: number } | null>(
    null
  )

  useLayoutEffect(() => {
    const deleting = deletingRef.current
    if (!deleting) {
      return
    }
    if (deleting.worktreeId !== activeWorktreeId) {
      deletingRef.current = null
      return
    }
    if (deleting.paths.some((path) => rowProjection.hasPath(path))) {
      return
    }
    deletingRef.current = null
    const lastIndex = rowProjection.getVisibleCount() - 1
    if (lastIndex >= 0 && document.activeElement === document.body) {
      const index = Math.min(deleting.index, lastIndex)
      // The first deleted row can be outside the drawn rows.
      scrollToIndex(index)
      createFileExplorerRowFocusController(
        () => containerRef.current,
        () => containerRef.current?.contains(document.activeElement) === true
      ).focusRowAtIndex(index)
    }
  }, [activeWorktreeId, containerRef, rowProjection, scrollToIndex])

  return useCallback(
    (nodes) => {
      const paths = nodes.map((node) => node.path)
      const indexes = paths.flatMap((path) => rowProjection.getIndexByPath(path) ?? [])
      deletingRef.current =
        indexes.length > 0
          ? { worktreeId: activeWorktreeId, paths, index: Math.min(...indexes) }
          : null
      requestDeleteAll(nodes)
    },
    [activeWorktreeId, requestDeleteAll, rowProjection]
  )
}
