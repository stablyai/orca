import { botRefKey } from '@/lib/bot-hosts'
import { readBotItemsNeedingOwner, readBotPairedServerAsk } from '@/lib/bot-catalog-snapshot'
import { botAttentionCount, readPublishedBotNeedsYou } from './needs-you/bot-needs-you-published'
import { askPaneCount, type BotAskPermissions } from './folders/bot-folder-attention'
import type { Bot } from '../../../../shared/bot-types'

/** How many Needs you a bot shows, from the same sources the folder question badge counts: what
 *  is published for it, or its Items needing the owner plus a permission prompt, paired ask or
 *  live waiting panes. Shared by the folder question badge (`bot-folder-attention`) and the folder
 *  filter's G rule (S-DOT-7), so both judge "needs you > 0" alike. */
export function botNeedsYouCount(bot: Bot, asks: BotAskPermissions): number {
  const key = botRefKey(bot)
  return botAttentionCount(
    readPublishedBotNeedsYou(key),
    readBotItemsNeedingOwner(bot),
    readBotPairedServerAsk(bot),
    askPaneCount(asks, key)
  )
}
