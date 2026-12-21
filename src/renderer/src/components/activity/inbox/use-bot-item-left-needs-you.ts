import { useSyncExternalStore } from 'react'
import { readBotHostState, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import type { Bot } from '../../../../../shared/bot-types'
import { useNow } from '@/lib/window-activity/use-now'
import { botItemLeftNeedsYou } from './activity-inbox-bot-item-reads'
import { useBotNeedsYouItems } from './use-bot-needs-you-items'

/** Whether a fresh Needs you read from a live host confirms the bot's item `uid` left Needs you. */
export function useBotItemLeftNeedsYou(bot: Bot | null, uid: string | undefined): boolean {
  const list = useBotNeedsYouItems(bot)
  const hostLive = useSyncExternalStore(
    subscribeToBotChanges,
    () => bot !== null && readBotHostState(bot.hostId) === 'live'
  )
  const now = useNow(60_000, bot !== null)
  return bot !== null && uid !== undefined && botItemLeftNeedsYou(list, uid, now, hostLive)
}
