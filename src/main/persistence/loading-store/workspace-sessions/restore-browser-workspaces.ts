import { isBlankBrowserUrl, isEphemeralBrowserPageId } from '#shared/browser/browser-blank-page'
import { dedupeWorkspaceSessionBrowserWorkspaces } from '#shared/workspace-session/workspace-session-browser-dedupe'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { filterWorkspaceSessionTabs } from '#shared/workspace-session/workspace-session-tab-filter'

/** Only at cold load. Live layout writes still need the preview, and a server's clientHost
 * records must wait for the paired desktop to report which documents survived. */
export function restoreBrowserWorkspaces(saved: WorkspaceSessionState): WorkspaceSessionState {
  const session = dedupeWorkspaceSessionBrowserWorkspaces(saved)
  if (!session.browserPagesByWorkspace || !session.browserTabsByWorktree) {
    return session
  }
  const removed = new Map<string, Set<string>>()
  for (const [owner, tabs] of Object.entries(session.browserTabsByWorktree)) {
    let ids: Set<string> | undefined
    for (const tab of tabs) {
      const pages = session.browserPagesByWorkspace[tab.id]
      if (tab.clientHost || pages?.length !== 1) {
        continue
      }
      const page = pages[0]!
      if (
        !isEphemeralBrowserPageId(page.id) ||
        !isBlankBrowserUrl(page.url) ||
        !isBlankBrowserUrl(tab.url) ||
        page.workspaceId !== tab.id ||
        (page.remoteBrowserPageId && page.remoteBrowserPageId !== page.id) ||
        page.docLocation ||
        tab.docLocation ||
        page.convertedFrom ||
        page.convertedTo ||
        page.annotations?.length ||
        (tab.activePageId && tab.activePageId !== page.id) ||
        tab.pageIds?.some((id) => id !== page.id)
      ) {
        continue
      }
      ids ??= new Set<string>()
      ids.add(tab.id)
    }
    if (!ids) {
      continue
    }
    for (const row of session.unifiedTabs?.[owner] ?? []) {
      if (row.contentType === 'browser' && row.isPinned) {
        ids.delete(row.entityId)
      }
    }
    if (ids.size > 0) {
      removed.set(owner, ids)
    }
  }
  if (removed.size === 0) {
    return session
  }
  const browserTabsByWorktree = { ...session.browserTabsByWorktree }
  const browserPagesByWorkspace = { ...session.browserPagesByWorkspace }
  const activeBrowserTabIdByWorktree = { ...session.activeBrowserTabIdByWorktree }
  for (const [owner, ids] of removed) {
    browserTabsByWorktree[owner] = browserTabsByWorktree[owner]!.filter((tab) => !ids.has(tab.id))
    for (const id of ids) {
      delete browserPagesByWorkspace[id]
    }
    const active = activeBrowserTabIdByWorktree[owner]
    if (active && ids.has(active)) {
      activeBrowserTabIdByWorktree[owner] = browserTabsByWorktree[owner][0]?.id ?? null
    }
  }
  return filterWorkspaceSessionTabs(
    { ...session, browserTabsByWorktree, browserPagesByWorkspace, activeBrowserTabIdByWorktree },
    (owner, tab) => tab.contentType !== 'browser' || !removed.get(owner)?.has(tab.entityId)
  )
}
