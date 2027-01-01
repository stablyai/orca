// A chat one person shared with others who have the bot: who it is shared with, and setting that. Only
// a Member sees more by it, as anyone else sees every chat (teammate-rules.ts, rule 1); for everyone it
// is shared with, it then counts as their own in lists, search and news.
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '#shared/bot-types'
import type { BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { BotChatSharedWith } from '#shared/bots/chat-tree/bot-chat-tree'
import { botChatPerson } from '#shared/bots/chats/bot-chat-people'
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

type SharedBot = Pick<Bot, 'id' | 'shares'>

/** Everyone who has the bot now; whoever waits for their team's next read still has it. */
function peopleOf(runtime: OrcaRuntimeService, { id: botId, shares = [] }: SharedBot): string[] {
  const { shareRoles } = runtime.parts.bots.records
  return shares.flatMap((share) =>
    share.kind === 'account' &&
    shareRoles.accessOf({ botId, accountId: share.accountId }) !== 'none'
      ? [share.accountId]
      : []
  )
}

/** Who may be in a chat now, shared like this (`people`; `others` without its own person), and what of
 *  the sharing still counts: nobody without the bot, and nobody else once its own person lost it. */
function whoIsIn(
  runtime: OrcaRuntimeService,
  bot: SharedBot,
  chatId: string,
  share: BotChatShare
): { people: string[]; others: string[]; share: BotChatShare } {
  const have = peopleOf(runtime, bot)
  // Its stamp itself: `workPersonOfSession` calls every chat the owner's once no teammate is left.
  const person = chatWorkPerson(readBotConversationActsFor(runtime, chatId))
  const whose = person === 'owner' ? null : person.accountId
  if (whose !== null && !have.includes(whose)) {
    return { people: [], others: [], share: NOT_SHARED }
  }
  const others = have.filter((id) => id !== whose && chatSharedWith(share, id))
  return {
    people: whose === null ? others : [whose, ...others],
    others,
    share: { ...share, accountIds: share.accountIds.filter((id) => have.includes(id)) }
  }
}

/** Whom a chat's person may share it with. */
export const chatShareablePeople = (
  runtime: OrcaRuntimeService,
  bot: SharedBot,
  chatId: string
): string[] => whoIsIn(runtime, bot, chatId, { everyone: true, accountIds: [] }).others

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

/** Saves whom a chat is shared with, as far as it still counts. Whoever is in it no more, whatever the
 *  reason, loses it at once: what they have open of it closes, and their messages waiting in it go. */
export async function setBotChatShare(
  runtime: OrcaRuntimeService,
  bot: SharedBot,
  chatId: string,
  share: BotChatShare
): Promise<void> {
  const { botChatShares } = runtime.parts.orchestration.getOrchestrationDb()
  const before = botChatShares.listBotChatShares([chatId]).get(chatId) ?? NOT_SHARED
  const now = whoIsIn(runtime, bot, chatId, share)
  const had = peopleOf(runtime, bot).filter((id) => chatSharedWith(before, id))
  const lost = had.filter((id) => !now.people.includes(id))
  if (!isDeepStrictEqual(now.share, before)) {
    botChatShares.setBotChatShare(bot.id, chatId, now.share)
    const gained = now.others.filter((id) => !had.includes(id))
    runtime.parts.bots.chatSharesChanged({ botId: bot.id, gained, lost })
  }
  const { shareRoles } = runtime.parts.bots.records
  await withdrawMessagesOf(chatId, (accountId) => {
    const person = { botId: bot.id, accountId }
    const access = shareRoles.accessOf(person)
    // An Admin sees every chat, so theirs stay. Nor does waiting for the team's next read take anything
    // back: only losing this chat does.
    const isOut =
      shareRoles.roleOf(person) === 'member' &&
      !now.people.includes(accountId) &&
      (access !== 'paused' || lost.includes(accountId))
    return access === 'none' || isOut
  })
}

/** Takes back what waits in a chat from these teammates; the owner's own devices never carry their mark. */
async function withdrawMessagesOf(
  chatId: string,
  isGone: (accountId: string) => boolean
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const store = readAgentSessionRecordStore()
  const live = (store && lineageLiveSession(store, chatId)?.sessionId) ?? chatId
  await withdrawUnsettledQueuedMessages(host, live, {
    matches: ({ body: { typedBy } }) =>
      typedBy?.by === 'device' &&
      typedBy.share === true &&
      typedBy.accountId !== undefined &&
      isGone(typedBy.accountId)
  })
}

/** After a bot or its team changed: saves every sharing again as far as it still counts, so whoever lost
 *  the bot loses the chats too, and none comes back with a new invite. A bot missing from the list may
 *  only be switched off; a deleted one's shares go in `cleanupDeletedBotOrchestration`. */
export async function endChatSharesOfFormerTeammates(runtime: OrcaRuntimeService): Promise<void> {
  const shares = runtime.parts.orchestration.getExistingOrchestrationDb()?.botChatShares
  const bots = runtime.parts.bots.records.list()
  // Each is saved before its first wait, so no chat stays open behind another's.
  await Promise.all(
    (shares?.listEveryBotChatShare() ?? []).flatMap(({ botId, sessionId, share }) => {
      const bot = bots.find(({ id }) => id === botId)
      return bot ? [setBotChatShare(runtime, bot, sessionId, share)] : []
    })
  )
}
