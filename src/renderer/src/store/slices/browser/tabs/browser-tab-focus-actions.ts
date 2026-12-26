import { clearPendingFrameDrawnFollow } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-follow-intent'
import type { BrowserSlice, ClosedBrowserWorkspaceSnapshot } from '../browser-slice-contract'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import { findWorkspace } from '../pages/browser-page-records'
import { restoreRecentlyClosedTabPosition } from '../../tabs/recently-closed-tab-position'
import { isDesktopActiveTrackedBrowserPage } from '../hosts/browser-host-state'
import type { BrowserWorkspace } from '#shared/browser/workspaces/browser-workspace-types'
import {
  afterPendingEntityTabs,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createBrowserTabFocusActions(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<BrowserSlice, 'reopenClosedBrowserTab' | 'setActiveBrowserTab'> {
  return {
    reopenClosedBrowserTab: (worktreeId, browserTabId, activate = true) => {
      // Why: read and pop atomically inside set() so two rapid Cmd+Shift+T presses can't both restore the same entry (TOCTOU).
      let entryToRestore: ClosedBrowserWorkspaceSnapshot | undefined

      set((s) => {
        const recentlyClosed = s.recentlyClosedBrowserTabsByWorktree[worktreeId] ?? []
        const index =
          browserTabId === undefined
            ? 0
            : recentlyClosed.findIndex((entry) => entry.workspace.id === browserTabId)
        entryToRestore = index === -1 ? undefined : recentlyClosed[index]
        if (!entryToRestore) {
          return s
        }
        return {
          recentlyClosedBrowserTabsByWorktree: {
            ...s.recentlyClosedBrowserTabsByWorktree,
            [worktreeId]: recentlyClosed.filter((_, at) => at !== index)
          }
        }
      })

      if (!entryToRestore) {
        return null
      }
      /** The restored record; as proposed until main's frame draws it. */
      const restoredRecord = (restored: BrowserWorkspace): BrowserWorkspace | null =>
        get().browserTabsByWorktree[worktreeId]?.find((tab) => tab.id === restored.id) ??
        (hasPendingEntityTab(worktreeId, restored.id) ? restored : null)

      const snap = entryToRestore.workspace
      const pages = entryToRestore.pages
      const sessionProfileId = snap.sessionProfileId ?? null
      const sessionPartition = snap.sessionPartition ?? null

      if (pages.length === 0) {
        const restored = get().createBrowserTab(worktreeId, snap.url, {
          title: snap.title,
          activate,
          sessionProfileId,
          sessionPartition,
          ...(snap.docLocation ? { docLocation: snap.docLocation } : {}),
          targetGroupId: entryToRestore.position?.groupId,
          // Why: replay of a layout that already existed — restoring must not rearrange it.
          placementFixed: true
        })
        const position = entryToRestore.position
        // The tab moves once main's frame drew it.
        afterPendingEntityTabs(worktreeId, restored.id, () =>
          restoreRecentlyClosedTabPosition(get, worktreeId, restored.id, position)
        )
        return restoredRecord(restored)
      }

      // Why: append remaining pages in original order so multi-page workspaces preserve their page sequence.
      const [firstPage, ...restPages] = pages
      const restored = get().createBrowserTab(worktreeId, firstPage.url, {
        title: firstPage.title,
        activate,
        sessionProfileId,
        sessionPartition,
        targetGroupId: entryToRestore.position?.groupId,
        // Why: replay of a layout that already existed — restoring must not rearrange it.
        placementFixed: true,
        browserRuntimeEnvironmentId: firstPage.browserRuntimeEnvironmentId,
        ...(firstPage.docLocation ? { docLocation: firstPage.docLocation } : {})
      })

      const position = entryToRestore.position
      const selectRestoredPage = (): void => {
        // Why: duplicate URLs are valid, so matching by URL can pick the wrong copy; restore preserves order, so map by index.
        const activePageId = snap.activePageId
        if (activePageId) {
          const restoredPages = get().browserPagesByWorkspace[restored.id] ?? []
          const activePageIndex = pages.findIndex((orig) => orig.id === activePageId)
          const targetPage = activePageIndex !== -1 ? restoredPages[activePageIndex] : null
          if (targetPage && targetPage.id !== restoredPages[0]?.id) {
            get().setActiveBrowserPage(restored.id, targetPage.id, {
              notifyActivation:
                activate && get().activeBrowserTabIdByWorktree[worktreeId] === restored.id
            })
          }
        }

        restoreRecentlyClosedTabPosition(get, worktreeId, restored.id, position)
      }
      // Add the pages once main drew the tab, and select once it added them.
      afterPendingEntityTabs(worktreeId, restored.id, () => {
        for (const p of restPages) {
          get().createBrowserPage(restored.id, p.url, {
            activate: false,
            title: p.title,
            browserRuntimeEnvironmentId: p.browserRuntimeEnvironmentId,
            ...(p.docLocation ? { docLocation: p.docLocation } : {})
          })
        }
        afterPendingEntityTabs(worktreeId, restored.id, selectRestoredPage)
      })
      return restoredRecord(restored)
    },

    setActiveBrowserTab: (tabId, targetWorktreeId) => {
      set((s) => {
        const browserTab = findWorkspace(s.browserTabsByWorktree, tabId)
        if (!browserTab) {
          return s
        }
        // Floating/background activation must not move global selection or break agent-auto-ack targeting (agent-auto-ack-targets.ts).
        const scopeWorktreeId = targetWorktreeId ?? browserTab.worktreeId
        return {
          ...(scopeWorktreeId === s.activeWorktreeId
            ? { activeBrowserTabId: tabId, activeTabType: 'browser' as const }
            : {}),
          activeBrowserTabIdByWorktree: {
            ...s.activeBrowserTabIdByWorktree,
            [browserTab.worktreeId]: tabId
          },
          activeTabTypeByWorktree: {
            ...s.activeTabTypeByWorktree,
            [browserTab.worktreeId]: 'browser'
          }
        }
      })

      // Why: notify the CDP bridge of the active guest; it keys on page IDs not workspace IDs, so resolve the workspace's active page.
      const workspace = findWorkspace(get().browserTabsByWorktree, tabId)
      if (workspace) {
        clearPendingFrameDrawnFollow(workspace.worktreeId)
      }
      const activePage = workspace?.activePageId
        ? (get().browserPagesByWorkspace[workspace.id] ?? []).find(
            (page) => page.id === workspace.activePageId
          )
        : undefined
      if (
        workspace?.activePageId &&
        isDesktopActiveTrackedBrowserPage(
          get(),
          workspace.worktreeId,
          workspace.activePageId,
          activePage?.browserRuntimeEnvironmentId,
          { scopeWorktreeId: targetWorktreeId ?? workspace.worktreeId }
        ) &&
        typeof window !== 'undefined' &&
        window.api?.browser
      ) {
        window.api.browser
          .notifyActiveTabChanged({ browserPageId: workspace.activePageId })
          .catch(() => {})
      }

      const isBrowserTab = (entry: Tab): boolean =>
        entry.contentType === 'browser' && entry.entityId === tabId
      // The owner's bucket holds the tab; scan every workspace only for a stray entry.
      const ownerWorktreeId = targetWorktreeId ?? workspace?.worktreeId
      const ownedItem = ownerWorktreeId
        ? get().unifiedTabsByWorktree[ownerWorktreeId]?.find(isBrowserTab)
        : undefined
      if (ownedItem) {
        get().activateTab(ownedItem.id, { worktreeId: ownerWorktreeId })
        return
      }
      const item = Object.values(get().unifiedTabsByWorktree).flat().find(isBrowserTab)
      if (item) {
        get().activateTab(item.id)
      }
    }
  }
}
