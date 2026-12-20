import { useMemo } from 'react'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import { botTileLeaves } from '../../../../shared/bots/bot-tile-layout'
import { isBotHomeTab } from '../../../../shared/bots/bot-home-tab'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { NativeChatTileTarget } from '../native-chat/pane/routing/native-chat-tile-targets'
import { useBotTileState } from './bot-tile-state'

export function useBotTileSurface(activeWorktreeId: string | null, activeHostId: string | null) {
  const enabled = useBotsEnabled()
  const bots = useBots(enabled)
  const layout = useBotTileState()
  const leaves = useMemo(() => botTileLeaves(layout.root), [layout.root])
  const visible =
    enabled &&
    leaves.length > 1 &&
    leaves.some((leaf) => {
      const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
      return (
        bot &&
        folderWorkspaceKey(bot.folderWorkspaceId) === activeWorktreeId &&
        bot.hostId === activeHostId
      )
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
  const targets = useMemo<NativeChatTileTarget[]>(
    () =>
      leaves.flatMap((leaf, index) => {
        const bot = bots.find((item) => item.id === leaf.botId && item.hostId === leaf.hostId)
        const homeTabId = ids[index]
        return bot && homeTabId
          ? [
              {
                worktreeId: folderWorkspaceKey(bot.folderWorkspaceId),
                homeTabId,
                paneId: leaf.paneId,
                hostId: leaf.hostId
              }
            ]
          : []
      }),
    [bots, ids, leaves]
  )
  return { bots, layout, visible, targets }
}
