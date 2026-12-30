import { useCallback } from 'react'
import { botItemPaneKey } from '../../../src/shared/bots/chats/bot-notification-pane-keys'
import type { ActivityBotRow } from '../activity/activity-entries'
import type { AgentListRow } from '../agents/agent-list-rows'
import { useOpenBotHome } from '../bots/chats/use-open-bot-home'
import type { FeedAskRow } from './feed-ask-rows'
import type { FeedAsk } from './use-feed-asks'

/** Where a Needs you line goes, on Feed and the Bots tab alike: a chat's ask opens the chat, an item or
 *  a person's request opens it on its bot, and a bot with several asks opens its Items list. */
export function useOpenFeedAsk(openChat: (agent: AgentListRow, bot?: ActivityBotRow) => void) {
  const openBotHome = useOpenBotHome({ standalone: true })
  const openAsk = useCallback(
    (ask: FeedAsk, matchedBot?: ActivityBotRow) =>
      ask.kind === 'agent'
        ? openChat(ask.row, matchedBot)
        : ask.kind === 'item'
          ? openBotHome(ask.bot, ask.bot.bot, {
              paneKey: botItemPaneKey(ask.item.uid),
              itemOnly: true
            })
          : openBotHome(ask.bot, ask.bot.bot, {
              accessRequestId: ask.request.requestId,
              itemOnly: true
            }),
    [openBotHome, openChat]
  )
  const openBotLine = useCallback(
    (line: Extract<FeedAskRow, { kind: 'bot' }>) =>
      line.more > 0
        ? openBotHome(line.bot, line.bot.bot, { itemsList: true })
        : openAsk(line.first, line.bot),
    [openBotHome, openAsk]
  )
  return { openAsk, openBotLine }
}
