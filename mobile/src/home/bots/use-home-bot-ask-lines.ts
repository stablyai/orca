import { useCallback, useMemo } from 'react'
import type { AgentListRow } from '../../agents/agent-list-rows'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { feedAskRows, feedAskText } from '../feed-ask-rows'
import { useFeedAsks } from '../use-feed-asks'
import { useOpenFeedAsk } from '../use-open-feed-ask'
import type { HomeBotRow } from './home-bot-rows'
import type { HomeBotAskLine } from './MobileHomeBotListRow'

/** Each asking bot's line for the Bots tab, by row key, in Feed's words and with Feed's taps. */
export function useHomeBotAskLines(input: {
  agents: readonly AgentListRow[]
  rows: readonly HomeBotRow[]
  clients: readonly { hostId: string; client: RpcClient }[]
  active: boolean
  now: number
  onOpenBot: (row: HomeBotRow) => void
}): {
  askLines: ReadonlyMap<string, HomeBotAskLine>
  askCount: number
  askingBotIds: ReadonlySet<string>
} {
  const t = useMobileTranslation()
  const { rows, onOpenBot } = input
  const { asks, askingBotIds } = useFeedAsks({
    agents: input.agents,
    bots: rows,
    clients: input.clients,
    active: input.active,
    now: input.now
  })
  // A bot's own chat asking: open the bot, whose home is that chat.
  const openChat = useCallback(
    (agent: AgentListRow) => {
      const bot = rows.find((row) => row.kind === 'bot' && row.bot.id === agent.entry.bot?.id)
      if (bot) {
        onOpenBot(bot)
      }
    },
    [rows, onOpenBot]
  )
  const { openBotLine } = useOpenFeedAsk(openChat)
  const { askLines, askCount } = useMemo(() => {
    const lines = new Map<string, HomeBotAskLine>()
    let count = 0
    for (const line of feedAskRows(asks, rows)) {
      if (line.kind === 'bot') {
        count += 1 + line.more
        lines.set(line.bot.key, {
          text: feedAskText(line.first, t),
          more: line.more,
          onPress: () => openBotLine(line)
        })
      }
    }
    return { askLines: lines, askCount: count }
  }, [asks, rows, t, openBotLine])
  return { askLines, askCount, askingBotIds }
}
