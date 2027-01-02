// Sharing a chat and taking it back: who may be in it now, and the one cut when that gets smaller.
import { isDeepStrictEqual } from 'node:util'
import type { Bot } from '#shared/bot-types'
import { isBotChatSharingReleased } from '#shared/bots/sharing/bot-chat-sharing-release'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  chatSharedWith,
  NOT_SHARED,
  type BotChatShare
} from '../../runtime/orchestration/db/bot-requests/bot-chat-share-store'
import { withdrawUnsettledQueuedMessages } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-queued-stop'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../access/bot-conversation-acts-for'
import { chatWorkPerson } from './chat-work-person'
import type { TabTeammate } from './teammate-rules'
import { authorLostChat } from './waiting-message-author'

type SharedBot = Pick<Bot, 'id' | 'shares' | 'folderWorkspaceId'>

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

/** Who may be in a chat now because it is shared like this, and what of the sharing still counts: nobody
 *  without the bot, and nobody at all once its own person lost it. That person is in it anyway, so never
 *  among the people, nor those who `gained` or `lost` it since it was shared as `before`. */
function whoIsIn(
  runtime: OrcaRuntimeService,
  bot: SharedBot,
  chatId: string,
  share: BotChatShare,
  before = NOT_SHARED
): Record<'people' | 'gained' | 'lost', string[]> & { share: BotChatShare } {
  const have = peopleOf(runtime, bot)
  // Its stamp itself: `workPersonOfSession` calls every chat the owner's once no teammate is left.
  const person = chatWorkPerson(readBotConversationActsFor(runtime, chatId))
  const whose = person === 'owner' ? null : person.accountId
  const counts =
    whose !== null && !have.includes(whose)
      ? NOT_SHARED
      : { ...share, accountIds: share.accountIds.filter((id) => have.includes(id)) }
  const among = (shared: BotChatShare) =>
    have.filter((id) => id !== whose && chatSharedWith(shared, id))
  const people = among(counts)
  const had = among(before)
  return {
    people,
    gained: people.filter((id) => !had.includes(id)),
    lost: had.filter((id) => !people.includes(id)),
    share: counts
  }
}

/** Whom a chat's person may share it with. */
export const chatShareablePeople = (
  runtime: OrcaRuntimeService,
  bot: SharedBot,
  chatId: string
): string[] => whoIsIn(runtime, bot, chatId, { everyone: true, accountIds: [] }).people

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

/** Before the lists go out again: a Member who has the chat open is told why its tab goes. */
function noteWhoLost(
  runtime: OrcaRuntimeService,
  { id: botId, folderWorkspaceId }: SharedBot,
  chatId: string,
  { gained, lost }: Record<'gained' | 'lost', readonly string[]>
): void {
  if (!isBotChatSharingReleased()) {
    return
  }
  const rootOf = createChatOrcaSessionIdResolver()
  for (const accountId of [...gained, ...lost]) {
    runtime.parts.chats.personChatTabs.noteTakenBack(
      personWorkspaceKey({ folderWorkspaceId, botId, accountId }),
      (sessionId) => rootOf(sessionId) === chatId,
      lost.includes(accountId) && isMember(runtime, { botId, accountId })
    )
  }
}

const isMember = (runtime: OrcaRuntimeService, person: TabTeammate): boolean =>
  runtime.parts.bots.records.shareRoles.accessOf(person) === 'member'

/** Saves whom a chat is shared with, as far as it still counts. Whoever is in it no more, whatever the
 *  reason, loses it at once: what they have open of it closes, and their messages waiting in it go.
 *  Somebody new gets it only after what still waits of an earlier time is gone; else it is refused. */
export async function setBotChatShare(
  runtime: OrcaRuntimeService,
  bot: SharedBot,
  chatId: string,
  share: BotChatShare
): Promise<void> {
  lastAsked.set(chatId, share)
  try {
    await saveBotChatShare(runtime, bot, chatId, share)
  } finally {
    if (lastAsked.get(chatId) === share) {
      lastAsked.delete(chatId)
    }
  }
}

/** What people asked for last, by chat, while it is being saved. */
const lastAsked = new Map<string, BotChatShare>()

async function saveBotChatShare(
  runtime: OrcaRuntimeService,
  bot: SharedBot,
  chatId: string,
  share: BotChatShare
): Promise<void> {
  const { botChatShares } = runtime.parts.orchestration.getOrchestrationDb()
  const saved = () => botChatShares.listBotChatShares([chatId]).get(chatId) ?? NOT_SHARED
  const save = (next: BotChatShare): void => {
    const before = saved()
    const { share: now, people, gained, lost } = whoIsIn(runtime, bot, chatId, next, before)
    const openedBy = before.openedBy?.filter((id) => people.includes(id))
    const row = {
      everyone: now.everyone,
      accountIds: now.accountIds,
      ...(openedBy?.length ? { openedBy } : {})
    }
    if (!isDeepStrictEqual(row, before)) {
      botChatShares.setBotChatShare(bot.id, chatId, row)
      noteWhoLost(runtime, bot, chatId, { gained, lost })
      runtime.parts.bots.chatSharesChanged({ botId: bot.id, gained, lost })
    }
  }
  const { people, gained } = whoIsIn(runtime, bot, chatId, share, saved())
  if (gained.length === 0) {
    save(share)
    // The share is saved by now, so a failure here is no failure of it.
    await withdrawWhatTheLostWrote(runtime, chatId).catch((error: unknown) =>
      console.error(
        '[bots] could not take back waiting messages of a chat no longer shared:',
        error
      )
    )
    return
  }
  save({ everyone: false, accountIds: people.filter((id) => !gained.includes(id)) })
  await withdrawWhatTheLostWrote(runtime, chatId, { unopened: true })
  // Whoever asked for something else meanwhile, as the owner who stopped it, comes first.
  if (lastAsked.get(chatId) !== share) {
    throw new Error('Whom this chat is shared with changed meanwhile. Try again.')
  }
  save(share)
}

/** So the cards go at once: the same question stops every one that is about to run. `unopened`: also in a
 *  chat that isn't open. */
async function withdrawWhatTheLostWrote(
  runtime: OrcaRuntimeService,
  chatId: string,
  { unopened = false } = {}
): Promise<void> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const store = readAgentSessionRecordStore()
  const live = (store && lineageLiveSession(store, chatId)?.sessionId) ?? chatId
  if (unopened) {
    await host.conversation(live)
  }
  await withdrawUnsettledQueuedMessages(host, live, {
    matches: ({ body }) => authorLostChat(runtime, live, body.typedBy)
  })
}

/** After a bot or its team changed: saves every sharing again as far as it still counts, so whoever lost
 *  the bot loses the chats too, and none comes back with a new invite. A bot missing from the list may
 *  only be switched off; a deleted one's shares go in `cleanupDeletedBotOrchestration`. */
export async function endChatSharesOfFormerTeammates(runtime: OrcaRuntimeService): Promise<void> {
  runtime.parts.chats.personChatTabs.keepTakenBack((person) => isMember(runtime, person))
  const shares = runtime.parts.orchestration.getExistingOrchestrationDb()?.botChatShares
  const bots = runtime.parts.bots.records.list()
  // Each is saved before its first wait, so no chat stays open behind another's.
  await Promise.all(
    (shares?.listEveryBotChatShare() ?? []).flatMap(({ botId, sessionId, share }) => {
      const bot = bots.find(({ id }) => id === botId)
      return bot ? [saveBotChatShare(runtime, bot, sessionId, share)] : []
    })
  )
}
