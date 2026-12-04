import type {
  BrowserSlice,
  BrowserSliceGet,
  BrowserSliceSet,
  ClosedBrowserWorkspaceSnapshot
} from '../browser-slice-contract'
import { findWorkspace } from '../pages/browser-page-records'
import { restoreRecentlyClosedTabPosition } from '../../tabs/recently-closed-tab-position'
import { isDesktopActiveTrackedBrowserPage } from '../hosts/browser-host-state'
import type { BrowserWorkspace } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import {
  afterPendingEntityTabs,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'

/** The CDP bridge tracks the active guest by page ID. */
export function notifyActiveBrowserTab(
  state: ReturnType<BrowserSliceGet>,
  workspace: BrowserWorkspace | null | undefined,
  worktreeId: string,
  scopeWorktreeId?: string
): void {
  const browserPageId = workspace?.activePageId
  if (!browserPageId) {
    return
  }
  const activePage = state.browserPagesByWorkspace[workspace.id]?.find(
    (page) => page.id === browserPageId
  )
  if (
    isDesktopActiveTrackedBrowserPage(
      state,
      worktreeId,
      browserPageId,
      activePage?.browserRuntimeEnvironmentId,
      { scopeWorktreeId }
    ) &&
    typeof window !== 'undefined' &&
    window.api?.browser
  ) {
    window.api.browser.notifyActiveTabChanged({ browserPageId }).catch(() => {})
  }
}

/** Focus the browser’s visible placement while retaining its source-owned page records. */
export function createBrowserTabFocusActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'reopenClosedBrowserTab' | 'setActiveBrowserTab'> {
  return {
    reopenClosedBrowserTab: (worktreeId, browserTabId) => {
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
      /** The restored record; a layout-owner build's, before main's frame drew it, as proposed. */
      const restoredRecord = (restored: BrowserWorkspace): BrowserWorkspace | null =>
        Object.values(get().browserTabsByWorktree)
          .flat()
          .find((tab) => tab.id === restored.id) ??
        (hasPendingEntityTab(worktreeId, restored.id) ? restored : null)

      const snap = entryToRestore.workspace
      const pages = entryToRestore.pages
      const sessionProfileId = snap.sessionProfileId ?? null
      const sessionPartition = snap.sessionPartition ?? null

      if (pages.length === 0) {
        const restored = get().createBrowserTab(snap.worktreeId, snap.url, {
          placementWorkspaceId: worktreeId,
          title: snap.title,
          activate: true,
          sessionProfileId,
          sessionPartition,
          ...(snap.docLocation ? { docLocation: snap.docLocation } : {}),
          targetGroupId: entryToRestore.position?.groupId
        })
        const position = entryToRestore.position
        // A layout-owner build's tab moves once main's frame drew it.
        afterPendingEntityTabs(worktreeId, restored.id, () =>
          restoreRecentlyClosedTabPosition(get, worktreeId, restored.id, position)
        )
        return restoredRecord(restored)
      }

      // Why: append remaining pages in original order so multi-page workspaces preserve their page sequence.
      const [firstPage, ...restPages] = pages
      const restored = get().createBrowserTab(snap.worktreeId, firstPage.url, {
        placementWorkspaceId: worktreeId,
        title: firstPage.title,
        activate: true,
        sessionProfileId,
        sessionPartition,
        targetGroupId: entryToRestore.position?.groupId,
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
            get().setActiveBrowserPage(restored.id, targetPage.id)
          }
        }

        restoreRecentlyClosedTabPosition(get, worktreeId, restored.id, position)
      }
      // A layout-owner build adds the pages once main drew the tab, and selects once it added them.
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
            [scopeWorktreeId]: tabId
          },
          activeTabTypeByWorktree: {
            ...s.activeTabTypeByWorktree,
            [scopeWorktreeId]: 'browser'
          }
        }
      })

      const state = get()
      const workspace = findWorkspace(state.browserTabsByWorktree, tabId)
      if (workspace) {
        notifyActiveBrowserTab(state, workspace, workspace.worktreeId, targetWorktreeId)
      }

      const item = Object.values(get().unifiedTabsByWorktree)
        .flat()
        .find((entry) => entry.contentType === 'browser' && entry.entityId === tabId)
      if (item) {
        get().activateTab(item.id)
      }
    }
  }
}
