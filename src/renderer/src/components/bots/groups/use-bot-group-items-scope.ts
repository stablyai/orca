import { useState } from 'react'
import { botRefKey } from '@/lib/bot-hosts'
import { appStoreActions } from '@/store/actions'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { useAppStoreFieldsWhen, useAppStoreKey } from '@/store/use-app-store-keys'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { BotGroupItemsScope } from '#shared/bots/groups/bot-group-items-scope'

export type GroupItemsView = BotGroupItemsScope | 'thread'

/** The room picker and list must agree, including older tabs whose host is carried by the workspace. */
export function useFrontGroupRoomId(group: BotGroup) {
  return useAppStoreFieldsWhen(
    Boolean(group.threads?.length),
    [
      'activeView',
      'activeWorkspaceKey',
      'activeWorkspaceExecutionHostId',
      'activeWorktreeId',
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'unifiedTabsByWorktree'
    ],
    (state) => {
      const tab = selectFrontTab(state)
      const hostId = tab?.executionHostId ?? state.activeWorkspaceExecutionHostId
      return tab?.contentType === 'room' && (!hostId || hostId === group.hostId)
        ? tab.entityId
        : null
    },
    null
  )
}

/** Following the front room is local to this panel. Only the group/Everywhere choice is saved. */
export function useBotGroupItemsScope(group: BotGroup) {
  const key = botRefKey(group)
  const everywhere = useAppStoreKey('botGroupItemsEverywhere', (keys) => keys.includes(key))
  const [follow, setFollow] = useState(false)
  const roomId = useFrontGroupRoomId(group)
  const current = roomId === group.id ? group : group.threads?.find((room) => room.id === roomId)
  const thread = follow ? current : undefined
  // A missing room must not expand a temporary thread filter to an earlier Everywhere choice.
  const scope: GroupItemsView = thread ? 'thread' : !follow && everywhere ? 'all' : 'group'
  const setScope = (next: GroupItemsView): void => {
    setFollow(next === 'thread')
    if (next !== 'thread') {
      appStoreActions.setBotGroupItemsScope(key, next)
    }
  }
  return { scope, setScope, thread, canFollow: Boolean(current) }
}
