import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAccessRequests } from '@/lib/bot-access-requests'
import type { Bot } from '../../../../shared/bot-types'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import {
  botNeedsYouCount,
  botNowForReader,
  botWaitingChats,
  type BotNeed,
  type BotNow
} from '../../../../shared/bots/bot-now'
import { useListedBotItemsNeedingOwner } from '@/lib/bot-catalog-read'
import { usePublishBotNeedsYou } from './bot-needs-you-published'
import { useBotActivity } from './use-bot-activity'
import { useBotChatTree } from './use-bot-chat-tree'
import { useBotConnectorEntries, type BotConnectorEntry } from './bot-connector-entries'
import { chatPaneKey } from '../../../../shared/agent-session/view/structured-agent-session-projection'
import { usePairedServerAsks } from './use-paired-server-asks'
import { useBotOthersWorkScope } from '@/lib/bot-own-work'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { useBotSessionFeedState } from './bot-feed-home-status'

export type BotNowView = BotNow<BotConnectorEntry, HostAccessRequest>
export type BotNeedView = BotNeed<BotConnectorEntry, HostAccessRequest>

/** What needs the owner and what is working, for the panel header, Activity tab and list, and panel toggle. */
export function useBotNow(bot: Bot | null): BotNowView {
  // Other people's chats, workers and runs stay listed, uncounted (`botNowForReader`).
  const others = useBotOthersWorkScope(bot)
  const agentHostId = bot?.hostId ?? LOCAL_EXECUTION_HOST_ID
  const activity = useBotActivity(bot)
  const storeChatState = useAppStoreKey('agentStatusByPaneKey', (agentStatusByPaneKey) =>
    bot?.chatSessionId
      ? (agentStatusByPaneKey.get(chatPaneKey(bot.chatSessionId))?.state ?? null)
      : null
  )
  const ownershipSnapshot = useWindowOwnershipSnapshot()
  const ownedHere =
    bot === null ||
    isWorkspaceOwnedByThisWindow(
      folderWorkspaceKey(bot.folderWorkspaceId),
      bot.hostId,
      ownershipSnapshot
    )
  const feedChatState = useBotSessionFeedState(
    bot,
    bot?.chatSessionId ?? null,
    !ownedHere && storeChatState === null
  )
  const chatState = storeChatState ?? feedChatState
  const { chats } = useBotChatTree(bot)
  const waitingChats = useMemo(() => botWaitingChats(chats), [chats])
  const entries = useBotConnectorEntries(bot)
  const connectors = useMemo(() => entries.filter((entry) => entry.needsOwner), [entries])
  const requests = useAccessRequests(bot !== null)
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const accessRequests = useMemo(
    () => requests.filter((request) => request.botId === botId && request.hostId === hostId),
    [requests, botId, hostId]
  )
  const pairedAsks = usePairedServerAsks(bot)
  return useMemo(
    () =>
      botNowForReader(
        { activity, chatState, connectors, accessRequests, waitingChats, pairedAsks },
        others,
        agentHostId
      ),
    [activity, chatState, connectors, accessRequests, waitingChats, pairedAsks, others, agentHostId]
  )
}

/** The bot's Needs you count, unfiltered (`botNeedsYouCount`): the Items tab badge, the panel toggle,
 *  the header's dot and its line's count all read this. */
export function useBotNeedsYouCount(bot: Bot | null, now: Pick<BotNowView, 'needsYou'>): number {
  // The host's own count, sent with each items change: no surface reads the item list for it.
  const count = botNeedsYouCount(now.needsYou, useListedBotItemsNeedingOwner(bot) ?? 0)
  // The sidebar row and Cmd+J say this number too, without reads of their own.
  usePublishBotNeedsYou(bot, count)
  return count
}
