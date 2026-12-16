import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'

import { findWorkspace } from '../pages/browser-page-records'
import { sendBrowserLayoutCommand } from '../tabs/browser-layout-owner-commands'
import { reconcileBrowserProfileGuests } from './browser-profile-guest-reconciliation'
import type { PureClientDesktopBrowserTabMeta } from '../../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'

/**
 * A paired server's frames show a desktop-only tab in the profile this desktop saved for it, never
 * one the server names. So a switch the user makes is saved first, and the layout command goes out
 * only once main has applied it (main may still be loading its overlay); the server's echo then
 * matches it. Null when the tab is not a paired server's desktop-only tab.
 */
function saveDesktopOnlyProfileChoice(
  state: ReturnType<BrowserSliceGet>,
  tab: { readonly worktreeId: string; readonly clientHost?: { readonly desktopOnly?: boolean } },
  browserTabId: string,
  meta: PureClientDesktopBrowserTabMeta
): Promise<unknown> | null {
  const environmentId =
    tab.clientHost?.desktopOnly === true
      ? mirroredRuntimeEnvironmentIdForWorkspace(state, tab.worktreeId)
      : null
  const saved = environmentId
    ? window.api?.session?.savePureClientDesktopOverlay?.(environmentId, {
        browserTabMetaSet: { [browserTabId]: meta }
      })
    : undefined
  return saved ? saved.catch(() => {}) : null
}

export function createBrowserProfileSwitchActions(
  set: BrowserSliceSet,
  get: BrowserSliceGet
): Pick<BrowserSlice, 'switchBrowserTabProfile'> {
  return {
    switchBrowserTabProfile: (workspaceId, profileId, sessionPartition) => {
      const switchHere = (): void => {
        set((s) => {
          for (const [worktreeId, tabs] of Object.entries(s.browserTabsByWorktree)) {
            const tabIndex = tabs.findIndex((t) => t.id === workspaceId)
            if (tabIndex !== -1) {
              const updatedTabs = [...tabs]
              updatedTabs[tabIndex] = {
                ...updatedTabs[tabIndex],
                sessionProfileId: profileId,
                sessionPartition: sessionPartition ?? null
              }
              return {
                browserTabsByWorktree: {
                  ...s.browserTabsByWorktree,
                  [worktreeId]: updatedTabs
                }
              }
            }
          }
          return s
        })
        reconcileBrowserProfileGuests(get, workspaceId)
      }
      // Main switches the tab's profile; its frame shows the change.
      const tab = findWorkspace(get().browserTabsByWorktree, workspaceId)
      const switchThroughLayout = (): boolean =>
        !!tab &&
        sendBrowserLayoutCommand(
          get,
          tab.worktreeId,
          {
            type: 'setBrowserTabProfile',
            browserTabId: workspaceId,
            profileId,
            sessionPartition: sessionPartition ?? null
          },
          { here: switchHere, shown: () => reconcileBrowserProfileGuests(get, workspaceId) }
        )
      const saved = tab
        ? saveDesktopOnlyProfileChoice(get(), tab, workspaceId, {
            sessionProfileId: profileId,
            sessionPartition: sessionPartition ?? null
          })
        : null
      if (saved) {
        void saved.then(() => {
          if (!switchThroughLayout()) {
            switchHere()
          }
        })
        return
      }
      if (switchThroughLayout()) {
        return
      }
      switchHere()
    }
  }
}
