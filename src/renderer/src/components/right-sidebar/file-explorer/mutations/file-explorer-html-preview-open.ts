import {
  canShowWorkspaceFileBrowserAction,
  openFileInBrowserTab
} from '@/lib/browser/documents/file-preview'
import { beginLinkOpenRequest } from '@/lib/links/link-open-request'
import { captureLinkOpenIntent } from '@/lib/links/placement/link-open-intent'
import { useAppStore } from '@/store'
import { isHtmlFilePath } from '@/components/terminal-pane/links/files/local-html-file-destinations'
import { normalizeHtmlDefaultViewMode } from '../../../../../../shared/editor/html/html-default-view-mode'

/**
 * Opens a workspace HTML file as its rendered page when the user prefers Preview and this
 * workspace can show one. The page lands in `targetGroupId` (a drop target) or the focused
 * pane, like an editor open would. Returns false when the caller should open the source instead.
 */
export function openFileExplorerHtmlPreview(
  worktreeId: string,
  filePath: string,
  openSource: () => void,
  targetGroupId?: string
): boolean {
  const state = useAppStore.getState()
  if (
    normalizeHtmlDefaultViewMode(state.settings?.htmlDefaultViewMode) !== 'preview' ||
    !isHtmlFilePath(filePath) ||
    !canShowWorkspaceFileBrowserAction(state, worktreeId, filePath)
  ) {
    return false
  }
  const groupId = targetGroupId ?? state.activeGroupIdByWorktree[worktreeId]
  const group = state.groupsByWorktree[worktreeId]?.find((candidate) => candidate.id === groupId)
  // Pinning the link to the pane's active tab keeps the page in that pane; without a source the
  // link router opens beside the previous pane, and it reuses a page this pane already shows.
  const linkIntent = captureLinkOpenIntent(state, worktreeId, group?.activeTabId, {
    explicitSourceGroup: true
  })
  try {
    if (!linkIntent) {
      // An empty pane has no tab to anchor a link to; open the page into it directly.
      const plan = openFileInBrowserTab({
        filePath,
        worktreeId,
        ...(group ? { targetGroupId: group.id } : {})
      })
      if (plan.status === 'unsupported') {
        openSource()
      }
      return true
    }
    openFileInBrowserTab({
      filePath,
      worktreeId,
      linkContext: { linkIntent, isCurrentRequest: beginLinkOpenRequest() },
      onLinkOutcome: (outcome) => {
        // A click must still show the file; fall back to source when no page could open.
        if (outcome.status !== 'opened' && outcome.status !== 'superseded') {
          openSource()
        }
      }
    })
  } catch (error) {
    console.error('Opening the HTML preview failed; opening the source instead', error)
    openSource()
  }
  return true
}

/** Opens File Explorer HTML rows dropped on a pane as pages there; returns the paths left for the editor. */
export function openFileExplorerHtmlPreviewDrops(
  worktreeId: string,
  groupId: string | undefined,
  paths: readonly string[],
  openSource: (paths: readonly string[]) => void
): readonly string[] {
  return paths.filter(
    (path) => !openFileExplorerHtmlPreview(worktreeId, path, () => openSource([path]), groupId)
  )
}
