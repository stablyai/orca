import { PanelRightOpen, PanelTopOpen } from 'lucide-react'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useBots } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { Bot } from '../../../../shared/bot-types'
import { botTileLeaves } from '../../../../shared/bots/bot-tile-layout'
import { findBotByWorkspace } from './bot-workspace'
import { botTileCanSplit, openBotTile, useBotTileState } from './bot-tile-state'

export function BotTileMenuItems({ bot }: { bot: Bot }): React.JSX.Element | null {
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const bots = useBots()
  const state = useBotTileState()
  const current = findBotByWorkspace(bots, workspaceId, hostId ?? undefined)
  if (!current || (current.id === bot.id && current.hostId === bot.hostId)) {
    return null
  }
  const leaves = botTileLeaves(state.root)
  const targetVisible =
    leaves.length > 1 && leaves.some((leaf) => leaf.botId === bot.id && leaf.hostId === bot.hostId)
  const paneId =
    (leaves.length > 1 ? leaves : []).find(
      (leaf) => leaf.botId === current.id && leaf.hostId === current.hostId
    )?.paneId ?? null
  return (
    <>
      <ContextMenuItem
        disabled={!targetVisible && !botTileCanSplit(paneId, 'horizontal')}
        title="Requires at least 320 by 240 pixels per pane"
        onSelect={() => openBotTile(current, bot, 'horizontal')}
      >
        <PanelRightOpen className="size-3.5" />
        Open Home Chat to the Right
      </ContextMenuItem>
      <ContextMenuItem
        disabled={!targetVisible && !botTileCanSplit(paneId, 'vertical')}
        title="Requires at least 320 by 240 pixels per pane"
        onSelect={() => openBotTile(current, bot, 'vertical')}
      >
        <PanelTopOpen className="size-3.5" />
        Open Home Chat Below
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}
