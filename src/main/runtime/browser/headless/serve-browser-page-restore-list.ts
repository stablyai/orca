// Saved headless pages that can start on first use, read from the partition alone.

import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { findSavedBrowserPage } from './serve-browser-tab-layout'

export type RestorableBrowserPage = {
  /** The saved tab; a host's own tab is named by its page, a window's by its own id. */
  tabId: string
  pageId: string
  url: string
  title: string
  profileId: string | null
  worktreeId: string
}

/** Each saved tab's shown page, or every page of it when `allPages`. */
export function startableSavedPages(
  session: WorkspaceSessionState,
  worktreeId: string,
  allPages: boolean
): RestorableBrowserPage[] {
  return (session.browserTabsByWorktree?.[worktreeId] ?? []).flatMap((tab) => {
    const shown = tab.activePageId ?? tab.pageIds?.[0]
    const pageIds = allPages && tab.pageIds?.length ? tab.pageIds : shown ? [shown] : []
    return pageIds.flatMap((pageId) => {
      const page = findSavedBrowserPage(session, worktreeId, pageId)?.page
      // A document page is one desktop's; a remote page belongs to the host that ran it.
      if (!page || page.docLocation || page.remoteBrowserPageId) {
        return []
      }
      return [
        {
          tabId: tab.id,
          pageId: page.id,
          url: page.url,
          title: page.title,
          profileId: tab.sessionProfileId ?? null,
          worktreeId
        }
      ]
    })
  })
}
