import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'

import { findWorkspace } from '../pages/browser-page-records'
import { sendBrowserLayoutCommand } from '../tabs/browser-layout-owner-commands'
import { reconcileBrowserProfileGuests } from './browser-profile-guest-reconciliation'
import type { WindowLayoutCommand } from '@/runtime/workspace-layout/commands/layout-apply-send'
import { settleFrozenDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-desktop-overlay-sync'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'

/**
 * Which profile a paired server's desktop-only tab runs in is this desktop's choice: frames never
 * take it from the server. So the switch happens here, and the overlay saves it with the tab's
 * pages at once, for a window that draws the tab next. The server's shell is told too, as a record.
 */
function switchDesktopOnlyTab(
  get: BrowserSliceGet,
  tab: { readonly worktreeId: string },
  switchHere: () => void,
  command: Extract<WindowLayoutCommand, { type: 'setBrowserTabProfile' }>
): void {
  switchHere()
  const environmentId = mirroredRuntimeEnvironmentIdForWorkspace(get(), tab.worktreeId)
  if (environmentId) {
    void settleFrozenDesktopOverlays([environmentId], get())
  }
  sendBrowserLayoutCommand(get, tab.worktreeId, command, { here: () => {}, shown: () => {} })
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
      const command = {
        type: 'setBrowserTabProfile' as const,
        browserTabId: workspaceId,
        profileId,
        sessionPartition: sessionPartition ?? null
      }
      const tab = findWorkspace(get().browserTabsByWorktree, workspaceId)
      if (tab?.clientHost?.desktopOnly === true) {
        switchDesktopOnlyTab(get, tab, switchHere, command)
        return
      }
      // Main switches the tab's profile; its frame shows the change.
      if (
        tab &&
        sendBrowserLayoutCommand(get, tab.worktreeId, command, {
          here: switchHere,
          shown: () => reconcileBrowserProfileGuests(get, workspaceId)
        })
      ) {
        return
      }
      switchHere()
    }
  }
}
