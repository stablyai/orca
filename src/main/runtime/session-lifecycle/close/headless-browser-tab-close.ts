import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export type HeadlessBrowserRowCloseHost = {
  getWorkspaceSessionForWorktree: (worktreeId: string) => WorkspaceSessionState | null | undefined
  ownsWorkspaceInMainLayout: (worktreeId: string) => boolean
  closeTabsInMainLayout: (
    workspace: string,
    tabId: string,
    force: boolean | undefined
  ) => Promise<LayoutApplyReply>
  closeSavedBrowserPage: (worktreeId: string, pageId: string) => boolean
  closesSettled: () => Promise<void>
}

type MatchedPersistedBrowserTab = {
  browserTabId: string | null
  unifiedTabId: string | null
  savedPageIds: string[]
  isPinned: boolean
}

function findPersistedBrowserTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  tabId: string
): MatchedPersistedBrowserTab | null {
  const unifiedTabs = session.unifiedTabs?.[worktreeId] ?? []
  const browserTabs = session.browserTabsByWorktree?.[worktreeId] ?? []
  const matchedUnified = unifiedTabs.find(
    (entry) => entry.contentType === 'browser' && (entry.id === tabId || entry.entityId === tabId)
  )
  const matchedBrowser =
    (matchedUnified
      ? browserTabs.find((record) => record.id === matchedUnified.entityId)
      : undefined) ??
    browserTabs.find(
      (record) =>
        record.id === tabId ||
        record.pageIds?.includes(tabId) === true ||
        (session.browserPagesByWorkspace?.[record.id] ?? []).some((page) => page.id === tabId)
    )
  if (!matchedUnified && !matchedBrowser) {
    return null
  }
  const browserTabId = matchedBrowser?.id ?? matchedUnified?.entityId ?? null
  const unifiedTab =
    matchedUnified ??
    (browserTabId
      ? unifiedTabs.find(
          (entry) => entry.contentType === 'browser' && entry.entityId === browserTabId
        )
      : undefined)
  const savedPageIds = browserTabId
    ? (session.browserPagesByWorkspace?.[browserTabId] ?? []).map((page) => page.id)
    : []
  return {
    browserTabId,
    unifiedTabId: unifiedTab?.id ?? null,
    savedPageIds,
    isPinned: unifiedTab?.isPinned === true
  }
}

/** Retires a persisted headless browser tab through main layout when no browser backend is available (#70846). */
export async function closePersistedHeadlessBrowserTab(
  host: HeadlessBrowserRowCloseHost,
  worktreeId: string,
  tabId: string,
  force: boolean | undefined
): Promise<boolean> {
  const session = host.getWorkspaceSessionForWorktree(worktreeId)
  if (!session) {
    return false
  }
  const match = findPersistedBrowserTab(session, worktreeId, tabId)
  if (!match) {
    return false
  }
  if (!force && match.isPinned) {
    throw new Error('tab_pinned')
  }
  let closedViaSavedPages = false
  for (const pageId of match.savedPageIds) {
    if (host.closeSavedBrowserPage(worktreeId, pageId)) {
      closedViaSavedPages = true
    }
  }
  if (closedViaSavedPages) {
    await host.closesSettled()
  }
  if (match.unifiedTabId && host.ownsWorkspaceInMainLayout(worktreeId)) {
    const reply = await host.closeTabsInMainLayout(worktreeId, match.unifiedTabId, force)
    const refusal = reply.ok ? reply.result.refused?.[0]?.code : reply.code
    if (refusal && refusal !== 'tab_not_found' && refusal !== 'workspace_not_found') {
      throw new Error(refusal)
    }
    return true
  }
  return closedViaSavedPages
}
