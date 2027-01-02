import { browserMemoryGeneration } from '../../../browser/guest-lifecycle/browser-page-memory-state'
import type { BrowserTabInfo } from '#shared/browser/runtime/runtime-browser-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '#shared/remote-runtime/session-graph/runtime-session-contracts'

/** A browser tab as the tab bar shows it, whether or not its page has loaded. */
export type BrowserTabBarEntry = {
  browserPageId: string
  /** The workspace tab showing the page; inventory-only pages have none. */
  unifiedTabId?: string
  /** The browser workspace holding the page; fallback alias for copied workspace ids. */
  browserWorkspaceId?: string
  /** Client-placed tab (`tab.placement`); supplies tab-id metadata/aliases, not a host-recoverable tab. */
  clientHosted?: true
  worktreeId: string
  active?: boolean
  title: string
  url: string
  loadError: BrowserTabInfo['loadError']
  certificateFailure: BrowserTabInfo['certificateFailure']
  profileId?: string | null
  profileLabel?: string | null
  color?: string | null
  isPinned?: boolean
}

/** This window renders pages there, even in a workspace another runtime owns (This device in an SSH host's workspace). */
export function rendersBrowserPagesIn(
  snapshot: RuntimeMobileSessionTabsSnapshot | undefined
): boolean {
  return (snapshot?.browserPageInventory?.length ?? 0) > 0
}

const EMPTY_TAB_BAR_ENTRIES: readonly BrowserTabBarEntry[] = []
// Snapshots are immutable; cache per snapshot so repeated listings never rescan terminal-only snapshots.
const tabBarEntriesBySnapshot = new WeakMap<
  RuntimeMobileSessionTabsSnapshot,
  { result: readonly BrowserTabBarEntry[]; remaining: readonly BrowserTabBarEntry[] }
>()

function extractSnapshotBrowserTabBarEntries(snapshot: RuntimeMobileSessionTabsSnapshot): {
  result: readonly BrowserTabBarEntry[]
  remaining: readonly BrowserTabBarEntry[]
} {
  const cached = tabBarEntriesBySnapshot.get(snapshot)
  if (cached) {
    return cached
  }
  const inventory = snapshot.browserPageInventory
  const savedById =
    inventory && inventory.length > 0
      ? new Map(inventory.map((page) => [page.browserPageId, page]))
      : undefined
  const listed = new Set<string>()
  const result: BrowserTabBarEntry[] = []
  const remaining: BrowserTabBarEntry[] = []
  for (const tab of snapshot.tabs) {
    if (tab.type !== 'browser' || !tab.browserPageId) {
      continue
    }
    if (tab.placement?.kind === 'client') {
      result.push({
        browserPageId: tab.browserPageId,
        unifiedTabId: tab.id,
        browserWorkspaceId: tab.browserWorkspaceId,
        clientHosted: true,
        active: tab.id === snapshot.activeTabId,
        worktreeId: snapshot.worktree,
        title: tab.title,
        url: tab.url,
        loadError: tab.loadError ?? null,
        certificateFailure: tab.certificateFailure ?? null,
        profileId: tab.browserProfileId ?? null,
        ...(tab.color !== undefined ? { color: tab.color } : {}),
        ...(tab.isPinned !== undefined ? { isPinned: tab.isPinned } : {})
      })
      continue
    }
    if (tab.placement) {
      continue
    }
    const saved = savedById?.get(tab.browserPageId)
    if (inventory && !saved) {
      continue
    }
    listed.add(tab.browserPageId)
    result.push({
      browserPageId: tab.browserPageId,
      unifiedTabId: tab.id,
      browserWorkspaceId: tab.browserWorkspaceId,
      active: tab.id === snapshot.activeTabId,
      worktreeId: snapshot.worktree,
      title: saved?.title ?? tab.title,
      url: saved?.url ?? tab.url,
      loadError: saved ? saved.loadError : (tab.loadError ?? null),
      certificateFailure: saved ? saved.certificateFailure : (tab.certificateFailure ?? null),
      profileId: saved?.profileId ?? null,
      ...(tab.color !== undefined ? { color: tab.color } : {}),
      ...(tab.isPinned !== undefined ? { isPinned: tab.isPinned } : {})
    })
  }
  for (const page of inventory ?? []) {
    if (!listed.has(page.browserPageId)) {
      remaining.push({
        browserPageId: page.browserPageId,
        worktreeId: snapshot.worktree,
        title: page.title,
        url: page.url,
        loadError: page.loadError,
        certificateFailure: page.certificateFailure,
        profileId: page.profileId
      })
    }
  }
  const extracted = {
    result: result.length > 0 ? result : EMPTY_TAB_BAR_ENTRIES,
    remaining: remaining.length > 0 ? remaining : EMPTY_TAB_BAR_ENTRIES
  }
  tabBarEntriesBySnapshot.set(snapshot, extracted)
  return extracted
}

/**
 * The browser tabs of one worktree, or of every worktree, in tab-bar order. Read from the session
 * snapshot the renderer publishes on every tab change, which keeps restored tabs that never loaded.
 */
export function readBrowserTabBar(
  snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
  worktreeId: string | undefined,
  ownsWorkspace: (worktreeId: string) => boolean
): BrowserTabBarEntry[] {
  const selected = worktreeId
    ? [snapshots.get(worktreeId)].filter((snapshot) => snapshot !== undefined)
    : [...snapshots.values()]
  const result: BrowserTabBarEntry[] = []
  const remaining: BrowserTabBarEntry[] = []
  for (const snapshot of selected) {
    // Mirrored workspaces belong to their server, which alone can recover their pages.
    if (!ownsWorkspace(snapshot.worktree) && !rendersBrowserPagesIn(snapshot)) {
      continue
    }
    const extracted = extractSnapshotBrowserTabBarEntries(snapshot)
    result.push(...extracted.result)
    remaining.push(...extracted.remaining)
  }
  return [...result, ...remaining]
}

/** Tab-bar entries from one explicitly addressed list snapshot, including a teammate's own list. */
export function readBrowserTabBarForList(
  snapshots: ReadonlyMap<string, RuntimeMobileSessionTabsSnapshot>,
  list: string
): BrowserTabBarEntry[] {
  const snapshot = snapshots.get(list)
  return snapshot ? [...extractSnapshotBrowserTabBarEntries(snapshot).result] : []
}

/** Collapse duplicate rows without letting an inventory-only row erase tab identity or props. */
export function indexBrowserTabBarEntries(
  entries: readonly BrowserTabBarEntry[]
): Map<string, BrowserTabBarEntry> {
  const byPage = new Map<string, BrowserTabBarEntry>()
  for (const entry of entries) {
    const existing = byPage.get(entry.browserPageId)
    if (!existing) {
      byPage.set(entry.browserPageId, entry)
      continue
    }
    const unifiedTabId = entry.unifiedTabId ?? existing.unifiedTabId
    const color = entry.color !== undefined ? entry.color : existing.color
    const isPinned = entry.isPinned !== undefined ? entry.isPinned : existing.isPinned
    byPage.set(entry.browserPageId, {
      ...existing,
      ...entry,
      ...(unifiedTabId ? { unifiedTabId } : {}),
      ...(color !== undefined ? { color } : {}),
      ...(isPinned !== undefined ? { isPinned } : {})
    })
  }
  return byPage
}

/**
 * Lists the tab bar's tabs first, live pages where loaded and the bar's record otherwise, then live
 * pages the bar does not show yet (just created, or a tab's other pages), then client-hosted pages.
 */
export function mergeBrowserTabListing(input: {
  tabBar: readonly BrowserTabBarEntry[]
  liveTabs: readonly BrowserTabInfo[]
  clientTabs: readonly BrowserTabInfo[]
  routedPageId?: string | null
}): BrowserTabInfo[] {
  const liveById = new Map(input.liveTabs.map((tab) => [tab.browserPageId, tab]))
  const clientIds = new Set(input.clientTabs.map((tab) => tab.browserPageId))
  const listed = new Set<string>()
  const fromBar: BrowserTabInfo[] = []
  for (const entry of input.tabBar) {
    if (
      entry.clientHosted ||
      listed.has(entry.browserPageId) ||
      clientIds.has(entry.browserPageId)
    ) {
      continue
    }
    listed.add(entry.browserPageId)
    const live = liveById.get(entry.browserPageId)
    const unifiedTabId = entry.unifiedTabId ? { unifiedTabId: entry.unifiedTabId } : {}
    const tabProps = {
      ...(entry.color !== undefined ? { color: entry.color } : {}),
      ...(entry.isPinned !== undefined ? { isPinned: entry.isPinned } : {})
    }
    fromBar.push(
      live
        ? { ...live, ...unifiedTabId, ...tabProps, loaded: true }
        : {
            browserPageId: entry.browserPageId,
            ...unifiedTabId,
            index: 0,
            url: entry.url,
            title: entry.title,
            // Why: commands without --page restore and act on the routed page even when it is freed.
            active: entry.browserPageId === input.routedPageId,
            loadError: entry.loadError,
            certificateFailure: entry.certificateFailure,
            worktreeId: entry.worktreeId,
            profileId: entry.profileId ?? null,
            profileLabel: entry.profileLabel ?? null,
            ...tabProps,
            loaded: false
          }
    )
  }
  // Why clientIds: the client row stays the only entry for an id both registries hold.
  const serverTabs = input.liveTabs.filter((tab) => !clientIds.has(tab.browserPageId))
  const unlisted = serverTabs
    .filter((tab) => !listed.has(tab.browserPageId))
    .map((tab) => ({ ...tab, loaded: true }))
  // A client row wins over the tab-bar entry for the same page while preserving its workspace tab id.
  const barTabsByPage = indexBrowserTabBarEntries(input.tabBar)
  const clients = input.clientTabs.map((tab) => {
    const entry = barTabsByPage.get(tab.browserPageId)
    const unifiedTabId = tab.unifiedTabId ?? entry?.unifiedTabId
    return {
      ...tab,
      ...(unifiedTabId ? { unifiedTabId } : {}),
      ...(tab.color === undefined && entry?.color !== undefined ? { color: entry.color } : {}),
      ...(tab.isPinned === undefined && entry?.isPinned !== undefined
        ? { isPinned: entry.isPinned }
        : {}),
      loaded: true
    }
  })
  const tabs = [...fromBar, ...unlisted, ...clients]
  const fallbackId = (
    serverTabs[0] ??
    input.clientTabs[0] ??
    input.tabBar.find((entry) => !entry.clientHosted && entry.active) ??
    tabs[0]
  )?.browserPageId
  const noneActive = !tabs.some((tab) => tab.active)
  return tabs.map((tab, index) => ({
    ...tab,
    index,
    generation: browserMemoryGeneration(tab.browserPageId),
    active: tab.active || (noneActive && tab.browserPageId === fallbackId)
  }))
}

/** The pages open in the front tab of their workspace's tab bar. */
export function shownPageIds(tabBar: readonly BrowserTabBarEntry[]): Set<string> {
  return new Set(tabBar.filter((entry) => entry.active).map((entry) => entry.browserPageId))
}

/** Map a copied workspace tab id (or browser workspace id) to its `browserPageId`; direct page ids win. */
export function resolveBrowserPageIdFromTabBar(
  entries: readonly Pick<
    BrowserTabBarEntry,
    'browserPageId' | 'unifiedTabId' | 'browserWorkspaceId'
  >[],
  page: string
): string {
  if (entries.some((entry) => entry.browserPageId === page)) {
    return page
  }
  const match =
    entries.find((entry) => entry.unifiedTabId === page) ??
    entries.find((entry) => entry.browserWorkspaceId === page)
  return match?.browserPageId ?? page
}
