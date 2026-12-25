// Each bot's new Up next count, for its sidebar count and Activity tab; a look's suggestions and the owner's
// seeing them both send botsChanged, which reads it again.
import { useBotPanelFolded } from '@/components/bots/panel/use-bot-panel-fold'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { readHostBots } from './bot-catalog-snapshot'
import { createBotHostUnseenCounts } from './bot-host-per-bot-read'
import { callBotRpc, type BotRef } from './bot-hosts'
import { isWorkspaceOwnedByThisWindow } from './workspace/ownership/window-ownership-client'

const upNextCounts = createBotHostUnseenCounts('bots.upNext.unseen', ['lookAround', 'bot'], {
  shouldReadBot: (hostId: ExecutionHostId, botId: string) => {
    const bot = readHostBots(hostId).find((entry) => entry.id === botId)
    return !bot || isWorkspaceOwnedByThisWindow(folderWorkspaceKey(bot.folderWorkspaceId), hostId)
  },
  shouldReadHost: (hostId: ExecutionHostId) => {
    const bots = readHostBots(hostId)
    return (
      bots.length === 0 ||
      bots.some((bot) =>
        isWorkspaceOwnedByThisWindow(folderWorkspaceKey(bot.folderWorkspaceId), hostId)
      )
    )
  }
})

/**
 * The bot's new Up next suggestions; 0 when none, from a host that doesn't count them, or while the owner
 * keeps its Suggestions folded: they stay unseen until opened, without a count that never clears.
 */
export function useBotUpNextUnseen(bot: BotRef | null): number {
  const count = upNextCounts.useCount(bot)
  return useBotPanelFolded(bot?.id ?? null, 'suggestions') ? 0 : count
}

/** The owner saw the bot's Up next; its host stops counting what it lists as new. */
export async function markBotUpNextSeen(bot: BotRef): Promise<void> {
  try {
    await callBotRpc(bot, 'bots.upNext.seen', { botId: bot.id })
  } catch {}
  void upNextCounts.read(bot.hostId)
}
