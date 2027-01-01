// A chat one person shared with others who have the bot: who it is shared with, as
// bot-chat-share-changes.ts sets it. Only a Member sees more by it, as anyone else sees every chat
// (teammate-rules.ts, rule 1); for everyone it is shared with, it then counts as their own in lists,
// search and news.
import type { Bot } from '#shared/bot-types'
import type { BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { BotChatSharedWith } from '#shared/bots/chat-tree/bot-chat-tree'
import { botChatPerson } from '#shared/bots/chats/bot-chat-people'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { chatSharedWith } from '../../runtime/orchestration/db/bot-requests/bot-chat-share-store'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { BotConversationActsForSources } from '../access/bot-conversation-acts-for'

/** Which of these chats, by /clear root, are shared with this reader; the owner sees them all anyway. */
export function chatsSharedWith(
  sources: BotConversationActsForSources,
  chatIds: readonly string[],
  reader: BotHomeOf
): ReadonlySet<string> {
  const db = reader === 'owner' ? null : sources.parts.orchestration.getExistingOrchestrationDb()
  if (!db || reader === 'owner') {
    return new Set()
  }
  return new Set(
    [...db.botChatShares.listBotChatShares(chatIds)].flatMap(([chatId, share]) =>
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
  const db = sources.parts.orchestration.getExistingOrchestrationDb()
  return new Map(
    [...(db?.botChatShares.listBotChatShares(chatIds) ?? [])].map(([chatId, share]) => [
      chatId,
      {
        ...(share.everyone ? { everyone: true as const } : {}),
        people: share.accountIds.map((accountId) => botChatPerson(bot, accountId))
      }
    ])
  )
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
