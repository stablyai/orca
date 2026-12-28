import { useCallback, useMemo } from 'react'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { sideChatPaneKey } from '../../bots/mobile-bot-row-line'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { formatTimeAgo } from '../../worktree/agent-lineage/agent-row-display'
import { botAskCount, feedAskRows, feedAskText } from '../feed-ask-rows'
import type { FeedAsk } from '../use-feed-asks'
import { useOpenFeedAsk } from '../use-open-feed-ask'
import type { HomeBotRow } from './home-bot-rows'
import type { HomeBotAskLine } from './MobileHomeBotListRow'

/** Each asking bot's line for the Bots tab, by row key, in Feed's words and with Feed's taps. */
export function useHomeBotAskLines(input: {
  asks: readonly FeedAsk[]
  rows: readonly HomeBotRow[]
  unfetchedItemsByBot?: ReadonlyMap<string, number>
  now: number
  onOpenBot: (row: HomeBotRow, paneKey?: string) => void
}): {
  askLines: ReadonlyMap<string, HomeBotAskLine>
  askCount: number
} {
  const t = useMobileTranslation()
  const { asks, rows, unfetchedItemsByBot, now, onOpenBot } = input
  // A bot's chat asking: open the bot on that chat.
  const openChat = useCallback(
    (agent: AgentListRow) => {
      const bot = rows.find((row) => row.kind === 'bot' && row.bot.id === agent.entry.bot?.id)
      if (bot?.kind === 'bot') {
        onOpenBot(bot, sideChatPaneKey(agent.entry.agent, bot.bot.chatSessionId))
      }
    },
    [rows, onOpenBot]
  )
  const { openBotLine } = useOpenFeedAsk(openChat)
  const { askLines, askCount } = useMemo(() => {
    const lines = new Map<string, HomeBotAskLine>()
    const listed = feedAskRows(asks, rows, unfetchedItemsByBot)
    for (const line of listed) {
      if (line.kind === 'bot') {
        lines.set(line.bot.key, {
          text: feedAskText(line.first, t),
          more: line.more,
          age: formatTimeAgo(line.at, now, t),
          onPress: () => openBotLine(line)
        })
      }
    }
    return { askLines: lines, askCount: botAskCount(listed) }
  }, [asks, rows, unfetchedItemsByBot, now, t, openBotLine])
  return { askLines, askCount }
}
