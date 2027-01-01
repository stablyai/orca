// A chat one person shared with others who have the bot: who it is shared with, and setting that. Only
// a Member sees more by it, as anyone else sees every chat (teammate-rules.ts, rule 1); for everyone it
// is shared with, it then counts as their own in lists, search and news.
import type { Bot } from '#shared/bot-types'
import type { BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { BotChatSharedWith } from '#shared/bots/chat-tree/bot-chat-tree'
import { botChatPerson } from '#shared/bots/chats/bot-chat-people'
import { botShareUsable } from '#shared/bots/sharing/bot-team-shares'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  chatSharedWith,
  NOT_SHARED,
  type BotChatShare
} from '../../runtime/orchestration/db/bot-requests/bot-chat-share-store'
import { resolveStructuredWorkerIdentityForSession } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { withdrawUnsettledQueuedMessages } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-stop'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../access/bot-conversation-acts-for'
import { chatWorkPerson } from './chat-work-person'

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

/** Everyone the bot is shared with now, by account. */
export const teammatesOf = (bot: Pick<Bot, 'shares'>): string[] =>
  (bot.shares ?? []).flatMap((share) =>
    share.kind === 'account' && botShareUsable(share) ? [share.accountId] : []
  )

/** Whether nobody new would get the chat. */
export function narrowsChatShare(
  sources: BotConversationActsForSources,
  chatId: string,
  next: BotChatShare
): boolean {
  const now =
    sources.parts.orchestration
      .getExistingOrchestrationDb()
      ?.botChatShares.listBotChatShares([chatId])
      .get(chatId) ?? NOT_SHARED
  return (now.everyone || !next.everyone) && next.accountIds.every((id) => chatSharedWith(now, id))
}

/** Shares a chat with exactly these people. Whoever loses it loses it at once: what they have open of it
 *  closes, and their messages still waiting in it go. */
export async function setBotChatShare(
  runtime: OrcaRuntimeService,
  bot: Pick<Bot, 'id' | 'shares'>,
  chatId: string,
  share: BotChatShare
): Promise<void> {
  const botId = bot.id
  const { botChatShares } = runtime.parts.orchestration.getOrchestrationDb()
  const before = botChatShares.listBotChatShares([chatId]).get(chatId) ?? NOT_SHARED
  botChatShares.setBotChatShare(botId, chatId, share)
  const people = new Set([...teammatesOf(bot), ...before.accountIds])
  // "Everyone" counts its own person in too, who keeps the chat whatever the sharing says.
  const person = chatWorkPerson(readBotConversationActsFor(runtime, chatId))
  if (person !== 'owner') {
    people.delete(person.accountId)
  }
  const had = [...people].filter((accountId) => chatSharedWith(before, accountId))
  const has = [...people].filter((accountId) => chatSharedWith(share, accountId))
  const lost = had.filter((accountId) => !has.includes(accountId))
  const gained = has.filter((accountId) => !had.includes(accountId))
  runtime.parts.bots.chatSharesChanged({ botId, gained, lost })
  await withdrawMessagesOf(runtime, botId, chatId, lost)
}

/** An Admin who loses the sharing still sees the chat, so theirs stay. */
async function withdrawMessagesOf(
  runtime: OrcaRuntimeService,
  botId: string,
  chatId: string,
  lost: readonly string[]
): Promise<void> {
  const { shareRoles } = runtime.parts.bots.records
  const gone = lost.filter((accountId) => shareRoles.accessOf({ botId, accountId }) !== 'full')
  const host = getStructuredAgentSessionHost()
  if (gone.length === 0 || !host) {
    return
  }
  const store = readAgentSessionRecordStore()
  const live = (store && lineageLiveSession(store, chatId)?.sessionId) ?? chatId
  await withdrawUnsettledQueuedMessages(host, live, {
    matches: ({ body: { typedBy } }) =>
      typedBy?.by === 'device' &&
      typedBy.accountId !== undefined &&
      gone.includes(typedBy.accountId)
  })
}

/** After the bots' people changed: nobody without the bot keeps a chat shared with them, and a chat
 *  whose own person lost the bot is shared with nobody, so neither comes back with it. A bot missing
 *  from the list may only be switched off; a deleted one's go in `cleanupDeletedBotOrchestration`. */
export async function endChatSharesOfFormerTeammates(runtime: OrcaRuntimeService): Promise<void> {
  const store = runtime.parts.orchestration.getExistingOrchestrationDb()?.botChatShares
  for (const { botId, sessionId } of store?.listEveryBotChatShare() ?? []) {
    // Read again: somebody may have taken it back while an earlier one was being ended.
    const share = store?.listBotChatShares([sessionId]).get(sessionId)
    const bot = runtime.parts.bots.records.list().find(({ id }) => id === botId)
    if (!bot || !share) {
      continue
    }
    const whose = chatWorkPerson(readBotConversationActsFor(runtime, sessionId))
    const people = new Set(teammatesOf(bot))
    const next =
      whose !== 'owner' && !people.has(whose.accountId)
        ? NOT_SHARED
        : { ...share, accountIds: share.accountIds.filter((id) => people.has(id)) }
    if (next.everyone !== share.everyone || next.accountIds.length !== share.accountIds.length) {
      await setBotChatShare(runtime, bot, sessionId, next)
    }
  }
}
