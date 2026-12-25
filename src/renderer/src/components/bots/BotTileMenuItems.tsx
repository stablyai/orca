import { useTranslate } from '@/i18n/use-translate'
import { PanelRightOpen, PanelTopOpen } from 'lucide-react'
import { ContextMenuItem, ContextMenuSeparator } from '@/components/ui/context-menu'
import { useBots } from '@/lib/bot-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getWorkspaceMarkerWindowKey,
  useWindowOwnershipIndex
} from '@/lib/workspace/ownership/window-ownership-index'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../../../shared/bot-types'
import { botTileLeaves } from '../../../../shared/bots/bot-tile-layout'
import { findBotByWorkspace } from './bot-workspace'
import { openBotTile, useBotTileCanSplit, useBotTileState } from './bot-tile-state'

export function BotTileMenuItems({ bot }: { bot: Bot }): React.JSX.Element | null {
  const t = useTranslate()
  const workspaceId = useAppStoreKey('activeWorktreeId')
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId')
  const bots = useBots()
  const state = useBotTileState()
  const ownership = useWindowOwnershipIndex()
  const elsewhere = Boolean(
    getWorkspaceMarkerWindowKey(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId, ownership)
  )
  const current = findBotByWorkspace(bots, workspaceId, hostId ?? undefined)
  const leaves = botTileLeaves(state.root)
  const targetVisible =
    leaves.length > 1 && leaves.some((leaf) => leaf.botId === bot.id && leaf.hostId === bot.hostId)
  const paneId =
    (leaves.length > 1 ? leaves : []).find(
      (leaf) => leaf.botId === current?.id && leaf.hostId === current?.hostId
    )?.paneId ??
    (leaves.length > 1 ? (state.focusedPaneId ?? leaves[0]?.paneId) : null) ??
    null
  const canSplitRight = useBotTileCanSplit(paneId, 'horizontal')
  const canSplitBelow = useBotTileCanSplit(paneId, 'vertical')
  if (!current || (current.id === bot.id && current.hostId === bot.hostId)) {
    return null
  }
  return (
    <>
      <ContextMenuItem
        disabled={elsewhere || (!targetVisible && !canSplitRight)}
        title={
          elsewhere
            ? t('bots.tiles.openInAnotherWindow', 'Open in another window')
            : !targetVisible && !canSplitRight
              ? t('bots.tiles.tooSmall', 'Pane is too small to split')
              : undefined
        }
        onSelect={() => openBotTile(current, bot, 'horizontal')}
      >
        <PanelRightOpen className="size-3.5" />
        {t('bots.tiles.openRight', 'Open Home Chat to the Right')}
      </ContextMenuItem>
      <ContextMenuItem
        disabled={elsewhere || (!targetVisible && !canSplitBelow)}
        title={
          elsewhere
            ? t('bots.tiles.openInAnotherWindow', 'Open in another window')
            : !targetVisible && !canSplitBelow
              ? t('bots.tiles.tooSmall', 'Pane is too small to split')
              : undefined
        }
        onSelect={() => openBotTile(current, bot, 'vertical')}
      >
        <PanelTopOpen className="size-3.5" />
        {t('bots.tiles.openBelow', 'Open Home Chat Below')}
      </ContextMenuItem>
      <ContextMenuSeparator />
    </>
  )
}
