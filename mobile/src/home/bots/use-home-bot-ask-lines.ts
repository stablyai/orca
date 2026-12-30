import { useCallback, useMemo } from 'react'
import type { ActivityBotRow } from '../../activity/activity-entries'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { sideChatPaneKey } from '../../bots/mobile-bot-row-line'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { feedAskRows, feedAskText } from '../feed-ask-rows'
import type { FeedAsk } from '../use-feed-asks'
import { useOpenFeedAsk } from '../use-open-feed-ask'
import type { HomeBotRow } from './home-bot-rows'
import type { HomeBotAskLine } from './MobileHomeBotListRow'

/** What each asking bot waits for on the Bots tab, and what a tap on its count opens, by row key. */
export function useHomeBotAskLines(input: {
  asks: readonly FeedAsk[]
  unfetchedItemsByBot?: ReadonlyMap<string, number>
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}): ReadonlyMap<string, HomeBotAskLine> {
  const t = useMobileTranslation()
  const { asks, unfetchedItemsByBot, onOpenBot } = input
  // A bot's chat asking: open the bot on that chat.
  const openChat = useCallback(
    (agent: AgentListRow, bot: ActivityBotRow) =>
      onOpenBot(bot, sideChatPaneKey(agent.entry.agent, bot.bot.chatSessionId)),
    [onOpenBot]
  )
  const { openBotLine } = useOpenFeedAsk(openChat)
  return useMemo(() => {
    const lines = new Map<string, HomeBotAskLine>()
    for (const line of feedAskRows(asks, unfetchedItemsByBot)) {
      if (line.kind === 'bot') {
        lines.set(line.bot.key, {
          text: feedAskText(line.first, t),
          more: line.more,
          onPress: () => openBotLine(line)
        })
      }
    }
    return lines
  }, [asks, unfetchedItemsByBot, t, openBotLine])
}
