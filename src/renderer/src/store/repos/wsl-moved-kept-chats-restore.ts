import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppStoreGet } from '../types'
import { withoutWslMovedLocalRows } from './wsl-moved-local-session-rows'
import { movedProjectForKey } from './wsl-moved-projects'

/** Draws the saved chats of moved repos that startup left out. A workspace with tabs drawn is left alone. */
export async function showKeptWslMovedChats(get: AppStoreGet): Promise<void> {
  const session = withoutWslMovedLocalRows(
    // A read to look only: confirming it would end main's guard of workspaces still moving in here.
    await window.api.session.get(LOCAL_EXECUTION_HOST_ID, { deferHydrationConfirm: true }),
    get().wslMovedProjects
  )
  const { wslMovedProjects, unifiedTabsByWorktree, hydrateTabsSession } = get()
  const keys = Object.entries(session.unifiedTabs ?? {}).flatMap(([key, tabs]) =>
    tabs.length > 0 &&
    movedProjectForKey(wslMovedProjects, key)?.kind === 'repo' &&
    !unifiedTabsByWorktree[key]?.length &&
    isWorkspaceOwnedByThisWindow(key, LOCAL_EXECUTION_HOST_ID)
      ? [key]
      : []
  )
  if (keys.length > 0) {
    hydrateTabsSession(session, { replaceWorkspaceKeys: keys, wslMovedChatWorkspaceKeys: keys })
  }
}

export function startupSessionHydrated(): Promise<void> {
  return new Promise((resolve) => {
    if (useAppStore.getState().startupSessionHydrated) {
      resolve()
      return
    }
    const stop = subscribeAppStoreKeys(['startupSessionHydrated'], () => {
      if (useAppStore.getState().startupSessionHydrated) {
        stop()
        resolve()
      }
    })
  })
}
