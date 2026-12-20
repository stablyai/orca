import { readBotHostState } from '@/lib/bot-catalog-snapshot'
import { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { botTileLeaves } from '../../../../shared/bots/bot-tile-layout'
import { isBotHomeTab } from '../../../../shared/bots/bot-home-tab'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { NativeChatTileTarget } from '../native-chat/pane/routing/native-chat-tile-targets'
import { useBotTileState } from './bot-tile-state'
import { useBotTileLifecycle } from './use-bot-tile-lifecycle'
import {
  getWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'

export function useBotTileSurface(activeWorktreeId: string | null, activeHostId: string | null) {
  const enabled = useBotsEnabled()
  const bots = useBots(enabled)
  const layout = useBotTileState()
  const ownership = useWindowOwnershipIndex()
  useBotTileLifecycle(enabled, bots, layout)
  const leaves = useMemo(() => botTileLeaves(layout.root), [layout.root])
  const selectedId = useAppStoreFields(['groupsByWorktree', 'activeGroupIdByWorktree'], (state) => {
    if (!activeWorktreeId) {
      return null
    }
    const groups = state.groupsByWorktree[activeWorktreeId]
    return (
      groups?.find((group) => group.id === state.activeGroupIdByWorktree[activeWorktreeId]) ??
      groups?.[0]
    )?.activeTabId
  })
  const ids = useAppStoreKey(
    'unifiedTabsByWorktree',
    useShallow((byWorktree) =>
      leaves.map((leaf) => {
        const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
        if (!bot) {
          return null
        }
        const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
        return (
          (byWorktree[workspaceId] ?? []).find(
            (tab) =>
              isBotHomeTab(tab, bot) &&
              (tab.executionHostId === bot.hostId ||
                (!tab.executionHostId && bot.hostId === 'local'))
          )?.id ?? null
        )
      })
    )
  )
  const visible =
    enabled &&
    leaves.length > 1 &&
    leaves.some((leaf, index) => {
      const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
      return (
        bot &&
        (!selectedId || selectedId === ids[index]) &&
        folderWorkspaceKey(bot.folderWorkspaceId) === activeWorktreeId &&
        bot.hostId === activeHostId
      )
    })
  const targets: NativeChatTileTarget[] = leaves.flatMap((leaf, index) => {
    const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
    const homeTabId = ids[index]
    return bot &&
      homeTabId &&
      readBotHostState(leaf.hostId) === 'live' &&
      !getWorkspaceMarkerWindowKey(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId, ownership)
      ? [
          {
            worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
            homeTabId,
            paneId: leaf.paneId,
            hostId: leaf.hostId
          }
        ]
      : []
  })
  return { bots, layout, visible, targets }
}
