import { botMemberReason } from '@/lib/workspace/ownership/bot-member-limit'
import { botRefKey, botHostTarget } from '@/lib/bot-hosts'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import type { AppStateView } from '@/store/retained-views/app-state-view'
import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { readRequests, useAccessRequests } from '@/lib/bot-access-requests'
import type { Bot } from '#shared/bot-types'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import {
  botNeedsYouCount,
  botNowForReader,
  botWaitingChats,
  type BotNeed,
  type BotNow
} from '#shared/bots/needs-you/bot-now'
import { useListedBotItemsNeedingOwner } from '@/lib/bot-catalog'
import { usePublishBotNeedsYou } from './bot-needs-you-published'
import { readBotWishes, useBotWishes } from '../wishes/use-bot-wishes'
import { readBotActivity, useBotActivity } from '../work/use-bot-activity'
import { readBotChats, useBotChatTree } from '../chat-tree/use-bot-chat-tree'
import {
  readBotConnectorsNeedingOwner,
  useBotConnectorEntries,
  type BotConnectorEntry
} from '../connectors/bot-connector-entries'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { readPairedServerAsks, usePairedServerAsks } from '../hosts/use-paired-server-asks'
import { readBotOthersWorkScope, useBotOthersWorkScope } from '@/lib/bot-own-work'
import {
  isWorkspaceOwnedByThisWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  agentStatusEntryFromSessionSummary,
  useBotSessionFeedState
} from '../home-chat/bot-feed-home-status'

type BotNowView = BotNow<BotConnectorEntry, HostAccessRequest>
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
  // A Member signs in to none, so none waits on them.
  const member = botMemberReason(bot) !== null
  const connectors = useMemo(
    () => (member ? [] : entries.filter((entry) => entry.needsOwner)),
    [entries, member]
  )
  const requests = useAccessRequests(bot !== null)
  const botId = bot?.id ?? null
  const hostId = bot?.hostId ?? null
  const accessRequests = useMemo(
    () => requests.filter((request) => request.botId === botId && request.hostId === hostId),
    [requests, botId, hostId]
  )
  const pairedAsks = usePairedServerAsks(bot)
  const wishes = useBotWishes(member ? null : bot)
  return useMemo(
    () =>
      botNowForReader(
        { activity, chatState, connectors, accessRequests, waitingChats, pairedAsks, wishes },
        others,
        agentHostId
      ),
    [
      activity,
      chatState,
      connectors,
      accessRequests,
      waitingChats,
      pairedAsks,
      wishes,
      others,
      agentHostId
    ]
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

// First projection only. useBotNow subscribes to these inputs and reconciles changes before paint.
export function readBotNow(bot: Bot, view: AppStateView): BotNowView {
  let chatState = bot.chatSessionId
    ? (view.getState().agentStatusByPaneKey.get(chatPaneKey(bot.chatSessionId))?.state ?? null)
    : null
  if (
    !chatState &&
    bot.chatSessionId &&
    !isWorkspaceOwnedByThisWindow(folderWorkspaceKey(bot.folderWorkspaceId), bot.hostId)
  ) {
    const summary = getStructuredAgentSessionStatusFeed(botHostTarget(bot.hostId))
      .getSnapshot()
      .get(bot.chatSessionId)
    chatState = summary ? agentStatusEntryFromSessionSummary(summary).state : null
  }
  return botNowForReader(
    {
      activity: readBotActivity(bot),
      chatState,
      connectors: botMemberReason(bot) ? [] : readBotConnectorsNeedingOwner(bot),
      accessRequests: readRequests().filter(
        (request) => request.botId === bot.id && request.hostId === bot.hostId
      ),
      waitingChats: botWaitingChats(readBotChats(bot)),
      pairedAsks: readPairedServerAsks(botRefKey(bot)),
      wishes: botMemberReason(bot) ? [] : readBotWishes(bot)
    },
    readBotOthersWorkScope(bot),
    bot.hostId
  )
}
