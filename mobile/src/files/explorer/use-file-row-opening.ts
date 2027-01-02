import { useCallback, useEffect, useRef } from 'react'
import type { RouteHandoff } from '../../navigation/route-handoff'
import { noteUserOpen } from '../../query/user-open-intent'
import { navigateToMobileFilePreview } from '../preview/mobile-file-preview-navigation'
import type { ToggleDirectory, TreeNode } from './file-tree'
import { innerRepoOpenKey } from './mobile-inner-repo-status-query'
import type { useMobileFileExplorerSymlinks } from './use-mobile-file-explorer-symlinks'

/** What a tap on a row does: a file opens, a folder unfolds, and a link does whichever its target turns out to be. */
export function useFileRowOpening({
  hostId,
  worktreeId,
  worktreeName,
  router,
  embedded,
  onRequestClose,
  expanded,
  filtering,
  onToggleDirectory,
  symlinks
}: {
  hostId: string
  worktreeId: string
  worktreeName: string | undefined
  router: RouteHandoff
  embedded: boolean | undefined
  onRequestClose: (() => void) | undefined
  expanded: ReadonlySet<string>
  filtering: boolean
  onToggleDirectory: ToggleDirectory
  symlinks: ReturnType<typeof useMobileFileExplorerSymlinks>
}) {
  const { openSymlink, toggleDirectoryWithSymlinkRevalidation, cancelPendingSymlink } = symlinks
  const previewFile = useCallback(
    (relativePath: string, displayName: string, at?: { line: number; column: number }) => {
      cancelPendingSymlink()
      navigateToMobileFilePreview(
        router,
        {
          hostId,
          worktreeId,
          relativePath,
          name: displayName,
          worktreeName,
          ...(at ? { line: String(at.line), column: String(at.column) } : {})
        },
        { embedded, onRequestClose }
      )
    },
    [cancelPendingSymlink, embedded, hostId, onRequestClose, router, worktreeId, worktreeName]
  )
  const symlinkHandlersRef = useRef({ filtering, onToggleDirectory, previewFile })
  useEffect(() => {
    symlinkHandlersRef.current = { filtering, onToggleDirectory, previewFile }
  }, [filtering, onToggleDirectory, previewFile])
  const toggleDirectory = useCallback<ToggleDirectory>(
    (relativePath, folderChain) => {
      const opened = folderChain ?? [relativePath]
      if (!expanded.has(opened[0])) {
        opened.forEach((path) => noteUserOpen(innerRepoOpenKey(worktreeId, path)))
      }
      toggleDirectoryWithSymlinkRevalidation(
        relativePath,
        expanded,
        symlinkHandlersRef,
        folderChain
      )
    },
    [expanded, toggleDirectoryWithSymlinkRevalidation, worktreeId]
  )
  const openSymlinkNode = useCallback(
    (node: TreeNode) => openSymlink(node, symlinkHandlersRef),
    [openSymlink]
  )
  return { previewFile, toggleDirectory, openSymlink: openSymlinkNode }
}
