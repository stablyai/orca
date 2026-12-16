import { openWorkspaceBrowserTab } from '@/lib/browser/workspace/workspace-browser-tab-open'
import { showBrowserOpenFailure } from '@/lib/browser/workspace/workspace-browser-open-failure-toast'
import { beginPickedBrowserOpen } from '@/lib/browser/navigation/http-link-jira-routing'

/** The card's linked issue or review, opened in the workspace's own browser. */
export function openLinkedUrlInWorkspaceBrowser(worktreeId: string, url: string): Promise<void> {
  const isCurrentRequest = beginPickedBrowserOpen(url)
  return openWorkspaceBrowserTab({
    workspaceId: worktreeId,
    url,
    intent: { kind: 'url' },
    isCurrentRequest
  }).then(
    () => undefined,
    // A request a newer one replaced ends without throwing unless its cleanup failed.
    (error: unknown) => showBrowserOpenFailure(error)
  )
}
