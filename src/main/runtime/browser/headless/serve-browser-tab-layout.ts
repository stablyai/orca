// Persist headless browser tabs/pages like window-owned tabs; restart lists saved tabs but restores pages only on first use.

import type { BrowserPage } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import { BLANK_BROWSER_TAB_STATE } from '../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { randomUUID } from 'node:crypto'

export type ServeBrowserPageState = {
  worktreeId: string
  pageId: string
  url: string
  title: string
}

/** The saved browser tab showing this page, and the page; a host's own tab is named by its page. */
export function findSavedBrowserPage(
  session: WorkspaceSessionState,
  worktreeId: string,
  pageId: string
): { tabId: string; page: BrowserPage } | null {
  for (const tab of session.browserTabsByWorktree?.[worktreeId] ?? []) {
    const page = session.browserPagesByWorkspace?.[tab.id]?.find((entry) => entry.id === pageId)
    if (page) {
      return { tabId: tab.id, page }
    }
  }
  return null
}

/** The partition with a just-created page's tab, or null when it is saved already or refused. */
export function withOpenedServeBrowserTab(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  page: ServeBrowserPageState & { profileId?: string; groupId?: string }
): WorkspaceSessionState | null {
  if (findSavedBrowserPage(session, page.worktreeId, page.pageId)) {
    return null
  }
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
  const now = Date.now()
  const applied = applyLayoutCommand(
    loaded.layout,
    {
      type: 'openBrowserTab',
      workspace: page.worktreeId,
      pageId: page.pageId,
      ...(page.profileId ? { profileId: page.profileId } : {}),
      ...(page.groupId ? { groupId: page.groupId } : {})
    },
    { mintId: randomUUID, mintLeafId: randomUUID, now: () => now }
  )
  if (!applied.ok) {
    return null
  }
  const { facts } = loaded
  const state = { ...BLANK_BROWSER_TAB_STATE, url: page.url, title: page.title }
  const savedPage = servePageRecord(page, now)
  return saveWorkspaceLayout({
    ...loaded,
    layout: applied.model,
    facts: {
      ...facts,
      browserTabs: {
        ...facts.browserTabs,
        [page.worktreeId]: { ...facts.browserTabs[page.worktreeId], [page.pageId]: state }
      },
      browserPagesByWorkspace: { ...facts.browserPagesByWorkspace, [page.pageId]: [savedPage] }
    }
  })
}

function servePageRecord(
  page: ServeBrowserPageState,
  createdAt: number,
  browserTabId = page.pageId
): BrowserPage {
  return {
    ...BLANK_BROWSER_TAB_STATE,
    url: page.url,
    title: page.title,
    id: page.pageId,
    workspaceId: browserTabId,
    worktreeId: page.worktreeId,
    createdAt
  }
}

/** Attach the page record after openBrowserTab (tab named by the page) or openBrowserPage (an existing tab it joined); null if the tab vanished or the page is saved already. */
export function withServeBrowserPageRecord(
  session: WorkspaceSessionState,
  page: ServeBrowserPageState,
  browserTabId = page.pageId
): WorkspaceSessionState | null {
  const tabs = session.browserTabsByWorktree?.[page.worktreeId] ?? []
  const tab = tabs.find((entry) => entry.id === browserTabId)
  if (!tab || findSavedBrowserPage(session, page.worktreeId, page.pageId)) {
    return null
  }
  if (browserTabId !== page.pageId) {
    // A joined page is not the tab's first, so the tab's own address stays its shown page's.
    return {
      ...session,
      browserPagesByWorkspace: {
        ...session.browserPagesByWorkspace,
        [browserTabId]: [
          ...(session.browserPagesByWorkspace?.[browserTabId] ?? []),
          servePageRecord(page, Date.now(), browserTabId)
        ]
      }
    }
  }
  return {
    ...session,
    browserTabsByWorktree: {
      ...session.browserTabsByWorktree,
      [page.worktreeId]: tabs.map((entry) =>
        entry === tab ? { ...entry, url: page.url, title: page.title } : entry
      )
    },
    browserPagesByWorkspace: {
      ...session.browserPagesByWorkspace,
      [page.pageId]: [servePageRecord(page, tab.createdAt)]
    }
  }
}

/** The partition without one page of a tab that keeps others; null when the tab holds no other. */
export function withoutServeBrowserPage(
  session: WorkspaceSessionState,
  browserTabId: string,
  pageId: string
): WorkspaceSessionState | null {
  const pages = session.browserPagesByWorkspace?.[browserTabId] ?? []
  const kept = pages.filter((entry) => entry.id !== pageId)
  if (kept.length === 0 || kept.length === pages.length) {
    return null
  }
  return {
    ...session,
    browserPagesByWorkspace: { ...session.browserPagesByWorkspace, [browserTabId]: kept }
  }
}

/** The partition without a closed tab's page records; null when it holds none. */
export function withoutServeBrowserPages(
  session: WorkspaceSessionState,
  browserTabId: string
): WorkspaceSessionState | null {
  if (!session.browserPagesByWorkspace?.[browserTabId]) {
    return null
  }
  const { [browserTabId]: _closed, ...pages } = session.browserPagesByWorkspace
  return { ...session, browserPagesByWorkspace: pages }
}

/** The tab-bar entry showing a saved browser tab: a window's has its own id, a host's the tab's. */
export function savedBrowserTabEntryId(
  session: WorkspaceSessionState,
  worktreeId: string,
  browserTabId: string
): string {
  return (
    session.unifiedTabs?.[worktreeId]?.find(
      (entry) => entry.contentType === 'browser' && entry.entityId === browserTabId
    )?.id ?? browserTabId
  )
}

/** Update only address fields without reloading layout; null if absent or unchanged. */
export function withServeBrowserPageState(
  session: WorkspaceSessionState,
  page: ServeBrowserPageState
): WorkspaceSessionState | null {
  const saved = findSavedBrowserPage(session, page.worktreeId, page.pageId)
  if (!saved || (saved.page.url === page.url && saved.page.title === page.title)) {
    return null
  }
  const state = { url: page.url, title: page.title }
  const tabs = session.browserTabsByWorktree?.[page.worktreeId] ?? []
  return {
    ...session,
    browserTabsByWorktree: {
      ...session.browserTabsByWorktree,
      // The tab mirrors its shown page only.
      [page.worktreeId]: tabs.map((tab) =>
        tab.id === saved.tabId && showsPage(tab, page.pageId) ? { ...tab, ...state } : tab
      )
    },
    browserPagesByWorkspace: {
      ...session.browserPagesByWorkspace,
      [saved.tabId]: (session.browserPagesByWorkspace?.[saved.tabId] ?? []).map((entry) =>
        entry.id === page.pageId ? { ...entry, ...state } : entry
      )
    }
  }
}

/** Switch point: a host's tab records no active page, so the page it shows is its first. */
function showsPage(
  tab: { id: string; activePageId?: string | null; pageIds?: string[] },
  pageId: string
): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN
    ? (tab.activePageId ?? tab.pageIds?.[0] ?? tab.id) === pageId
    : !tab.activePageId || tab.activePageId === pageId
}

export type ServeBrowserPageProfile = {
  worktreeId: string
  pageId: string
  profileId: string
  sessionPartition: string
}

/** The layout command that keeps a saved tab's profile with its page's, or null when no saved tab shows it. */
export function serveBrowserTabProfileCommand(
  session: WorkspaceSessionState,
  page: ServeBrowserPageProfile
): Extract<LayoutCommand, { type: 'setBrowserTabProfile' }> | null {
  const saved = findSavedBrowserPage(session, page.worktreeId, page.pageId)
  return saved
    ? {
        type: 'setBrowserTabProfile',
        workspace: page.worktreeId,
        browserTabId: saved.tabId,
        profileId: page.profileId,
        sessionPartition: page.sessionPartition
      }
    : null
}

/** The partition with the saved tab in its page's new profile, or null when no saved tab shows it. */
export function withServeBrowserTabProfile(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  page: ServeBrowserPageProfile
): WorkspaceSessionState | null {
  const command = serveBrowserTabProfileCommand(session, page)
  if (!command) {
    return null
  }
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
  const applied = applyLayoutCommand(loaded.layout, command, {
    mintId: randomUUID,
    mintLeafId: randomUUID,
    now: Date.now
  })
  return applied.ok ? saveWorkspaceLayout({ ...loaded, layout: applied.model }) : null
}

/** The partition without the tab showing the page, or null when no saved tab shows it. */
export function withClosedServeBrowserTab(
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  worktreeId: string,
  pageId: string
): WorkspaceSessionState | null {
  const saved = findSavedBrowserPage(session, worktreeId, pageId)
  if (!saved) {
    return null
  }
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, session, nameBasedLoadContext())
  const applied = applyLayoutCommand(
    loaded.layout,
    {
      type: 'closeTabs',
      workspace: worktreeId,
      // Why (STA-11998): closeTabs takes the tab-bar id, which a window-saved tab keeps apart.
      tabIds: [savedBrowserTabEntryId(session, worktreeId, saved.tabId)],
      force: true
    },
    { mintId: randomUUID, mintLeafId: randomUUID, now: Date.now }
  )
  if (!applied.ok) {
    return null
  }
  const { [saved.tabId]: _closed, ...pages } = loaded.facts.browserPagesByWorkspace ?? {}
  return saveWorkspaceLayout({
    ...loaded,
    layout: applied.model,
    facts: { ...loaded.facts, browserPagesByWorkspace: pages }
  })
}
