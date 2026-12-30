import { isHtmlFilePath } from '#shared/file-links/html-file-url'
import { useAppStore } from '@/store/index'
import { canShowWorkspaceFileBrowserAction, openFileInBrowserTab } from './file-preview'

/** Opens a linked HTML file as a page; false when the caller should open its source instead. */
export function openLinkedHtmlPage(link: {
  filePath: string
  worktreeId: string
  anchor?: string | null
}): boolean {
  const { filePath, worktreeId, anchor } = link
  if (
    !isHtmlFilePath(filePath) ||
    !canShowWorkspaceFileBrowserAction(useAppStore.getState(), worktreeId, filePath)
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
