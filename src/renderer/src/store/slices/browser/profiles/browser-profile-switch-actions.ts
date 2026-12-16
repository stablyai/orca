import type { BrowserSlice, BrowserSliceGet, BrowserSliceSet } from '../browser-slice-contract'

import { findWorkspace } from '../pages/browser-page-records'
import { sendBrowserLayoutCommand } from '../tabs/browser-layout-owner-commands'
import { reconcileBrowserProfileGuests } from './browser-profile-guest-reconciliation'
import type { PureClientDesktopBrowserTabMeta } from '../../../../../../shared/workspace-session/pure-client-desktop-overlay'
import { mirroredRuntimeEnvironmentIdForWorkspace } from '@/runtime/web-session-tabs-sync/workspace-selection/mirrored-workspace-owner'

/**
 * A paired server's frames show a desktop-only tab in the profile this desktop saved for it, never
 * one the server names. So a switch the user makes is saved here first; the server's echo of the
 * switch then matches it. Sent before the layout command, so main has it before the echo arrives.
 */
function saveDesktopOnlyProfileChoice(
  state: ReturnType<BrowserSliceGet>,
  worktreeId: string,
  browserTabId: string,
  meta: PureClientDesktopBrowserTabMeta
): void {
  const environmentId = mirroredRuntimeEnvironmentIdForWorkspace(state, worktreeId)
  if (!environmentId) {
    return
  }
  void window.api?.session
    ?.savePureClientDesktopOverlay?.(environmentId, { browserTabMetaSet: { [browserTabId]: meta } })
    ?.catch?.(() => {})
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
      if (tab?.clientHost?.desktopOnly === true) {
        saveDesktopOnlyProfileChoice(get(), tab.worktreeId, workspaceId, {
          sessionProfileId: profileId,
          sessionPartition: sessionPartition ?? null
        })
      }
      if (
        tab &&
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
