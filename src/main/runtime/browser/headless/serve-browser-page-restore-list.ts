// Saved headless pages that can start on first use, read from the partition alone.

import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { BrowserTabClientHost } from '../../../../shared/browser/client-hosting/browser-tab-client-host'
import type { BrowserTabInfo } from '../../../../shared/browser/runtime/runtime-browser-contracts'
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
    // A paired desktop runs a client-hosted tab's page; the server never starts it.
    if (tab.clientHost) {
      return []
    }
    const shown = tab.activePageId ?? tab.pageIds?.[0]
    const pageIds = allPages && tab.pageIds?.length ? tab.pageIds : shown ? [shown] : []
    return pageIds.flatMap((pageId) => {
      const page = session.browserPagesByWorkspace?.[tab.id]?.find((entry) => entry.id === pageId)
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

/** The client-hosted tabs `drops` names, by the tab's host record and pages. */
export function clientHostedSavedTabs(
  session: WorkspaceSessionState,
  worktreeId: string,
  drops: (clientHost: BrowserTabClientHost, pageIds: readonly string[]) => boolean
): string[] {
  return (session.browserTabsByWorktree?.[worktreeId] ?? []).flatMap((tab) =>
    tab.clientHost && drops(tab.clientHost, tab.pageIds?.length ? tab.pageIds : [tab.id])
      ? [tab.id]
      : []
  )
}

export type SavedPartition = { worktreeId: string; session: WorkspaceSessionState }

/** Each named workspace's saved partition, once. */
export function savedPartitionsOf(
  worktreeIds: Iterable<string>,
  session: (worktreeId: string) => WorkspaceSessionState | null
): SavedPartition[] {
  return [...new Set(worktreeIds)].flatMap((worktreeId) => {
    const saved = session(worktreeId)
    return saved ? [{ worktreeId, session: saved }] : []
  })
}

/** Saved web pages, started or not and active or not, whose tab names this profile. */
export function savedPagesInProfile(
  saved: readonly SavedPartition[],
  profileId: string
): { worktreeId: string; pageId: string; tabId: string }[] {
  return saved.flatMap(({ worktreeId, session }) =>
    (session.browserTabsByWorktree?.[worktreeId] ?? [])
      // A desktop-hosted tab's page runs in that desktop's webview, never in this host's profile.
      .filter((tab) => tab.sessionProfileId === profileId && !tab.clientHost)
      .flatMap((tab) =>
        (session.browserPagesByWorkspace?.[tab.id] ?? [])
          .filter((page) => !page.docLocation && !page.remoteBrowserPageId)
          .map((page) => ({ worktreeId, pageId: page.id, tabId: tab.id }))
      )
  )
}

/** Profiles that this host's saved tabs name. */
export function savedTabProfileIds(saved: readonly SavedPartition[]): Set<string> {
  return new Set(
    saved.flatMap(({ worktreeId, session }) =>
      (session.browserTabsByWorktree?.[worktreeId] ?? []).flatMap((tab) =>
        tab.sessionProfileId && !tab.clientHost ? [tab.sessionProfileId] : []
      )
    )
  )
}

/** Saved tabs whose page has not started, listed as running tabs are. */
export function unstartedTabInfos(
  pages: readonly RestorableBrowserPage[],
  worktreeId: string
): BrowserTabInfo[] {
  return pages.map((page, index) => ({
    browserPageId: page.pageId,
    index,
    url: page.url,
    title: page.title,
    active: false,
    worktreeId,
    ...(page.profileId ? { profileId: page.profileId } : {})
  }))
}

/**
 * The saved tab that shows a page. A windowless host saves each page's record; a window keeps its
 * own, so there only main's record of a desktop-hosted tab names the page.
 */
export function savedTabOfPage(
  session: WorkspaceSessionState,
  worktreeId: string,
  pageId: string,
  windowless: boolean
): string | null {
  if (windowless) {
    const saved = findSavedBrowserPage(session, worktreeId, pageId)?.tabId
    if (saved) {
      return saved
    }
    // Desktop-only tabs (and saved tabs missing page rows) live in browserTabsByWorktree without server browserPagesByWorkspace entries.
    const tab = (session.browserTabsByWorktree?.[worktreeId] ?? []).find((entry) =>
      entry.pageIds?.length
        ? entry.pageIds.includes(pageId)
        : entry.id === pageId && !session.browserPagesByWorkspace?.[entry.id]?.length
    )
    return tab?.id ?? null
  }
  const tab = (session.browserTabsByWorktree?.[worktreeId] ?? []).find(
    (entry) =>
      entry.clientHost && (entry.pageIds?.length ? entry.pageIds : [entry.id]).includes(pageId)
  )
  return tab?.id ?? null
}
