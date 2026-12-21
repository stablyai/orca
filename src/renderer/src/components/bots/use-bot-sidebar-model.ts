import { useMemo } from 'react'
import { useBotHomeWorkspaces } from '@/lib/bot-catalog'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import type { BotWindowClaim } from '../../../../shared/window-ownership/window-claims'
import { physicalWorkspaceOf } from '../../../../shared/workspace/identity/person-workspace-key'
import { getHostKeyedBotSidebarEntries } from './bot-sidebar-entry-keys'
import { useBotWindowScopedLists } from './bot-window-scope'
import { useBotSidebarList } from './use-bot-sidebar-list'

export function useBotSidebarModel(
  windowScoped: boolean,
  tabScoped: boolean,
  scopedClaims?: readonly BotWindowClaim[]
) {
  const activeRoomId = useAppStoreFields(
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (s) => {
      const tab = selectFrontTab(s)
      return tab?.contentType === 'room' ? tab.entityId : null
    }
  )
  const cycleOrigin = useAppStoreFields(
    ['activeView', 'activeWorkspaceKey', 'activeWorktreeId'],
    selectSidebarCycleOrigin
  )
  const activeWorkspaceId = activeRoomId === null ? cycleOrigin : null
  const botWorkspaceId =
    tabScoped && activeWorkspaceId ? physicalWorkspaceOf(activeWorkspaceId) : activeWorkspaceId
  const scoped = useBotWindowScopedLists(windowScoped, scopedClaims)
  const { bots, groups } = scoped
  const folderWorkspaces = useBotHomeWorkspaces(bots, groups)
  const savedEntries = useMemo(
    () => getHostKeyedBotSidebarEntries(bots, groups, folderWorkspaces),
    [bots, groups, folderWorkspaces]
  )
  const list = useBotSidebarList(
    savedEntries,
    botWorkspaceId,
    activeWorkspaceId,
    tabScoped,
    !windowScoped && !tabScoped
  )
  return {
    ...scoped,
    activeRoomId,
    botWorkspaceId,
    savedEntries,
    list
  }
}
