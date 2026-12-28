import { useCallback, useRef } from 'react'
import type { TreeNode } from '@/lib/files/explorer/file-explorer-types'

export type IsClickOnRowMovedByOpenedLink = (node: TreeNode, clickCount: number) => boolean

/** Opening a folder link re-sorts it, so the rest of a double-click can land on another row. */
export function useOpenedLinkClickGuard(): {
  noteOpenedLink: (path: string) => void
  isClickOnRowMovedByOpenedLink: IsClickOnRowMovedByOpenedLink
} {
  const firstClickRef = useRef<{ path: string; openedLink: boolean } | null>(null)
  const noteOpenedLink = useCallback((path: string) => {
    if (firstClickRef.current?.path === path) {
      firstClickRef.current.openedLink = true
    }
  }, [])
  const isClickOnRowMovedByOpenedLink = useCallback((node: TreeNode, clickCount: number) => {
    if (clickCount <= 1) {
      firstClickRef.current = { path: node.path, openedLink: false }
      return false
    }
    const firstClick = firstClickRef.current
    return firstClick?.openedLink === true && firstClick.path !== node.path
  }, [])
  return { noteOpenedLink, isClickOnRowMovedByOpenedLink }
}
