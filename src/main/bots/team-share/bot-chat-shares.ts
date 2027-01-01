// A chat one person shared with others who have the bot: who it is shared with, as
// bot-chat-share-changes.ts sets it. Only a Member sees more by it, as anyone else sees every chat
// (teammate-rules.ts, rule 1); for everyone it is shared with, it then counts as their own in lists,
// search and news.
import type { Bot } from '#shared/bot-types'
import type { BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { BotChatSharedWith, BotChatTreeChat } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotChangeScope } from '#shared/bots/core/bot-change-scope'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import { botChatPerson } from '#shared/bots/chats/bot-chat-people'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  chatSharedWith,
  type BotChatShare
} from '../../runtime/orchestration/db/bot-requests/bot-chat-share-store'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { BotConversationActsForSources } from '../access/bot-conversation-acts-for'

/** How these chats, by /clear root, are shared; none counts as shared until sharing is released. */
function countedShares(
  sources: BotConversationActsForSources,
  chatIds: readonly string[]
): Map<string, BotChatShare> {
  return (
    (isBotChatSharingReleased() &&
      sources.parts.orchestration
        .getExistingOrchestrationDb()
        ?.botChatShares.listBotChatShares(chatIds)) ||
    new Map()
  )
}

/** Which of these chats, by /clear root, are shared with this reader; the owner sees them all anyway. */
export function chatsSharedWith(
  sources: BotConversationActsForSources,
  chatIds: readonly string[],
  reader: BotHomeOf
): ReadonlySet<string> {
  if (reader === 'owner') {
    return new Set()
  }
  return new Set(
    [...countedShares(sources, chatIds)].flatMap(([chatId, share]) =>
      chatSharedWith(share, reader.accountId) ? [chatId] : []
    )
  )
}

/** Whom each of these chats, by /clear root, is shared with, as their share rows name them. */
export function readBotChatSharedWith(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'>,
  chatIds: readonly string[]
): ReadonlyMap<string, BotChatSharedWith> {
  return new Map(
    [...countedShares(sources, chatIds)].map(([chatId, share]) => [
      chatId,
      {
        ...(share.everyone ? { everyone: true as const } : {}),
        people: share.accountIds.map((accountId) => botChatPerson(bot, accountId))
      }
    ])
  )
}

const isNewTo = (share: BotChatShare, accountId: string): boolean =>
  chatSharedWith(share, accountId) && !share.openedBy?.includes(accountId)

/** A Member's own list with what is new in it: a chat shared with them that they have not opened. Anyone
 *  else saw the chat before. Nor is a closed one new, which opens no chat that could clear it. */
export function withNewSharedChats<T extends { chats: BotChatTreeChat[] }>(
  sources: BotConversationActsForSources,
  read: T,
  { accountId }: { accountId: string }
): T {
  const shares = countedShares(
    sources,
    read.chats.map(({ chatId }) => chatId)
  )
  if (shares.size === 0) {
    return read
  }
  return {
    ...read,
    chats: read.chats.map((chat) => {
      const share = shares.get(chat.chatId)
      return share &&
        isNewTo(share, accountId) &&
        !chat.closed &&
        chat.person?.accountId !== accountId
        ? { ...chat, unseen: true }
        : chat
    })
  }
}

/** A teammate opened a chat, on any device: one shared with them is new to them no more. */
export function noteSharedChatOpened(
  runtime: BotConversationActsForSources & {
    parts: { bots: { notifyBotsChanged: (scope: BotChangeScope) => void } }
  },
  { botId, accountId }: { botId: string; accountId: string },
  sessionId: string
): void {
  if (!isBotChatSharingReleased()) {
    return
  }
  const chatId = createChatOrcaSessionIdResolver()(sessionId)
  const share = countedShares(runtime, [chatId]).get(chatId)
  if (!share || !isNewTo(share, accountId)) {
    return
  }
  runtime.parts.orchestration
    .getExistingOrchestrationDb()
    ?.botChatShares.setBotChatShare(botId, chatId, {
      ...share,
      openedBy: [...(share.openedBy ?? []), accountId]
    })
  runtime.parts.bots.notifyBotsChanged({ botIds: [botId], kinds: ['chats'] })
}

/** Whether a session's chat is shared with this account. */
export function isChatSharedWith(
  sources: BotConversationActsForSources,
  sessionId: string,
  accountId: string
): boolean {
  const root = createChatOrcaSessionIdResolver()(sessionId)
  return chatsSharedWith(sources, [root], { accountId }).has(root)
}

/** Whether a session's chat was shared with this account, and its sharing with them stopped. */
export function wasChatTakenBack(
  sources: BotConversationActsForSources,
  sessionId: string,
  accountId: string
): boolean {
  const shares = sources.parts.orchestration.getExistingOrchestrationDb()?.botChatShares
  return shares?.wasTakenBackFrom(accountId, createChatOrcaSessionIdResolver()(sessionId)) === true
}

/** The same, a worker's chat going by the chat its work came from. */
export function isInChatSharedWith(
  sources: BotConversationActsForSources,
  sessionId: string,
  accountId: string
): boolean {
  const db = sources.parts.orchestration.getExistingOrchestrationDb()
  const seen = new Set<string>()
  for (let chat: string | null = sessionId; db && chat && !seen.has(chat);) {
    if (isChatSharedWith(sources, chat, accountId)) {
      return true
    }
    seen.add(chat)
    const worker = resolveStructuredWorkerIdentityForSession(chat, db)
    chat = worker
      ? (db.dispatchLookup.getLatestDispatchForTerminal(worker.handle, worker.paneKey)
          ?.creator_orca_session_id ?? null)
      : null
  }
  return false
}
