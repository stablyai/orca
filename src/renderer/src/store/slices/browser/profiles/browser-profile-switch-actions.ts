import type { BrowserSlice } from '../browser-slice-contract'

import { PINNED_WEBSITES_OWNER_ID } from '#shared/browser/pinned-websites'
import { findWorkspace } from '../pages/browser-page-records'
import { sendBrowserLayoutCommand } from '../tabs/browser-layout-owner-commands'
import { reconcileBrowserProfileGuests } from './browser-profile-guest-reconciliation'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createBrowserProfileSwitchActions(
  set: AppStoreSet,
  get: AppStoreGet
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
      // Main switches the tab's profile; its frame shows the change. It has no record of a pinned website.
      const tab = findWorkspace(get().browserTabsByWorktree, workspaceId)
      if (
        tab &&
        tab.worktreeId !== PINNED_WEBSITES_OWNER_ID &&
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
      ) {
        return
      }
      switchHere()
    }
  }
}
