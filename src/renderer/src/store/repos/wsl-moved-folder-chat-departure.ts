import type { AppState } from '../types'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  isWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { filterWorkspaceSessionTabs } from '../../../../shared/workspace-session/workspace-session-tab-filter'
import { diffWindowOwnershipArrivals } from '@/runtime/workspace-layout/frames/workspace-layout-frame-drawn-workspaces'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  subscribeWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { holdsWslMovedFolderChat, isWslMovedFolderChat } from './wsl-moved-folder-chats'

/** Drops a moved folder's kept chats here once another window has the folder: that window draws them. */
export function dropDepartedWslMovedFolderChats(getState: () => AppState): () => void {
  let previous = getWindowOwnershipSnapshot()
  return subscribeWindowOwnershipSnapshot(() => {
    const next = getWindowOwnershipSnapshot()
    const { departed } = diffWindowOwnershipArrivals(previous, next, currentWindowKey())
    previous = next
    for (const key of departed) {
      const state = getState()
      if (!holdsWslMovedFolderChat(state, key)) {
        continue
      }
      const layout = state.layoutByWorktree[key]
      state.hydrateTabsSession(
        filterWorkspaceSessionTabs(
          {
            ...getDefaultWorkspaceSession(),
            unifiedTabs: { [key]: state.unifiedTabsByWorktree[key] ?? [] },
            tabGroups: { [key]: state.groupsByWorktree[key] ?? [] },
            ...(layout ? { tabGroupLayouts: { [key]: layout } } : {})
          },
          (owner, tab) => !isWslMovedFolderChat(state.wslMovedProjects, owner, tab)
        ),
        {
          replaceWorkspaceKeys: [key],
          additionalValidWorkspaceKeys: [isWorkspaceKey(key) ? key : worktreeWorkspaceKey(key)]
        }
      )
    }
  })
}
