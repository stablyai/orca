import { findBotGroupRoom, type BotGroup } from '../../../shared/bots/groups/bot-group'
import type { Tab } from '../../../shared/workspace-layout/tab-groups/tab-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { AppState } from '../store/types'
import { selectActiveTabForWorktree } from '../store/slices/tabs/active-tab-selection'
import { splitWindowsElsewhere } from './workspace/ownership/window-ownership-client'

/** The tab of one room in the group: the original room's, or a thread's. */
export function roomTab(
  state: AppState,
  group: Pick<BotGroup, 'folderWorkspaceId'>,
  roomId: string
) {
  return state.unifiedTabsByWorktree[folderWorkspaceKey(group.folderWorkspaceId)]?.find(
    (tab) => tab.contentType === 'room' && tab.entityId === roomId
  )
}

export function roomTabIsElsewhere(
  group: Pick<BotGroup, 'folderWorkspaceId' | 'hostId'>,
  tabId: string
): boolean {
  return splitWindowsElsewhere(folderWorkspaceKey(group.folderWorkspaceId), group.hostId).some(
    (entry) => entry.tabIds.includes(tabId)
  )
}

/** The group's thread this window last showed in its home; null for the original room or another tab. */
export function lastShownThread(
  state: AppState,
  group: BotGroup
): { tab: Tab; threadId: string } | null {
  const tab = selectActiveTabForWorktree(state, folderWorkspaceKey(group.folderWorkspaceId))
  if (tab?.contentType !== 'room' || roomTabIsElsewhere(group, tab.id)) {
    return null
  }
  const threadId = findBotGroupRoom([group], tab.entityId)?.threadId
  return threadId ? { tab, threadId } : null
}
