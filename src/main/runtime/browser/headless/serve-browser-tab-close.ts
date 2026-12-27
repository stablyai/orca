// What a headless host writes, then asks main, when it closes a saved page or tab.

import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  savedBrowserTabEntryId,
  withoutServeBrowserPage,
  withoutServeBrowserPages
} from './serve-browser-tab-layout'

export type ServeBrowserClose = {
  /** Drops the pages first, so the close is seen at once; a refused close leaves an unlisted tab. */
  change: (session: WorkspaceSessionState) => WorkspaceSessionState | null
  command: LayoutCommand
}

/** One page of a tab that keeps others closes alone; otherwise its whole tab closes. */
export function serveBrowserClose(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string,
  pageId?: string
): ServeBrowserClose {
  if (pageId && withoutServeBrowserPage(session, tabId, pageId)) {
    return {
      change: (next) => withoutServeBrowserPage(next, tabId, pageId),
      command: { type: 'closeBrowserPage', workspace: worktreeId, browserTabId: tabId, pageId }
    }
  }
  const savedTab = session.browserTabsByWorktree?.[worktreeId]?.find((entry) => entry.id === tabId)
  if (
    pageId &&
    savedTab?.pageIds &&
    savedTab.pageIds.length > 1 &&
    savedTab.pageIds.includes(pageId)
  ) {
    return {
      change: (next) => withoutServeBrowserPages(next, tabId, pageId),
      command: { type: 'closeBrowserPage', workspace: worktreeId, browserTabId: tabId, pageId }
    }
  }
  return {
    change: (next) => withoutServeBrowserPages(next, tabId),
    command: {
      type: 'closeTabs',
      workspace: worktreeId,
      tabIds: [savedBrowserTabEntryId(session, worktreeId, tabId)],
      force: true
    }
  }
}
