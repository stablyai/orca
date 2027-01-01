import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { useAppStore } from '@/store/index'
import { canShowWorkspaceFileBrowserAction, openFileInBrowserTab } from './file-preview'

/** Opens a linked HTML file as a page; false when the caller should open its source instead. */
export function openLinkedHtmlPage(link: {
  filePath: string
  worktreeId: string
  /** The server the link resolved on: null for this computer, undefined when nothing recorded one. */
  runtimeEnvironmentId: string | null | undefined
  anchor?: string | null
}): boolean {
  const { filePath, worktreeId, runtimeEnvironmentId, anchor } = link
  const state = useAppStore.getState()
  if (
    !isHtmlFilePath(filePath) ||
    !canShowWorkspaceFileBrowserAction(state, worktreeId, filePath)
  ) {
    return false
  }
  // The page opens from the workspace's current server, which may no longer be the link's.
  if (
    runtimeEnvironmentId !== undefined &&
    (runtimeEnvironmentId?.trim() || null) !==
      runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId)
  ) {
    return false
  }
  const plan = openFileInBrowserTab({
    filePath,
    worktreeId,
    ...(anchor ? { hash: `#${anchor}` } : {})
  })
  return plan.status !== 'unsupported'
}
