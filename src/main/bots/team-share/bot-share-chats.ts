// A teammate's chats on a shared agent: they reach every one of its chats (teammate-rules.ts, rule 1);
// whose a chat is (whom it acts for) decides only how it lists, never whether they may read it.
import type { BotRequestAsker, BotRequestPerson } from '../../../shared/bots/bot-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { actsForOwner, OWNER_ACTS_FOR, shareOwnsChat } from '../../../shared/bots/bot-acts-for'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { tabListTeammate, type TabPerson } from './teammate-rules'
import type { Bot } from '../../../shared/bot-types'
import type { BotChatTreeChat } from '../../../shared/bots/bot-chat-tree'
import { botChatPerson } from '../../../shared/bots/bot-chat-people'
import { botSharePersonName, type BotHomeOf } from '../../../shared/bots/bot-home-of'
import { hostChatId } from '../bot-chat-tree-viewer'
import type { BotShareCallerScope } from '../../runtime/rpc/callers/rpc-caller-scope'
import type { RpcContext } from '../../runtime/rpc/core'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botOfSession } from '../bot-session-tabs'
import {
  botHomesOfChats,
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../bot-conversation-acts-for'

export function botShareScopeOf(
  context: Pick<RpcContext, 'callerScope'>
): BotShareCallerScope | null {
  return context.callerScope?.kind === 'bot-share' ? context.callerScope : null
}

/** Whom a teammate's new chat acts for: them, as their share row names them now, never the owner. */
export function botShareAsker(
  bot: Pick<Bot, 'shares'>,
  scope: BotShareCallerScope
): BotRequestPerson {
  return botShareAccountAsker(bot, scope.accountId)
}

function botShareAccountAsker(bot: Pick<Bot, 'shares'>, accountId: string): BotRequestPerson {
  return {
    kind: 'person',
    source: 'orca',
    userId: accountId,
    name: botSharePersonName(bot, accountId),
    workspaceId: null,
    role: 'member'
  }
}

/** Whom a person's new chat in an agent's Home acts for, written as it is created, before it
 *  starts: the owner for his own, a teammate (as their share row names them now) for theirs. It is
 *  the one stamp its tab's person, and the person of the work it starts, are read from. Written only
 *  for a chat that does not exist yet: attaching to one that does (an old owner chat with no record
 *  included) never names whose it is. Any other workspace has one list and needs none. */
export function stampHomeChatActsFor(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'getOrchestrationDb'>,
  workspaceId: string,
  sessionId: string,
  person: TabPerson
): void {
  const bot = runtime.bots
    .list()
    .find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === workspaceId)
  const teammate = person === 'owner' ? null : tabListTeammate(person)
  const exists = getStructuredAgentSessionHost()?.deps.store.selectWritableRecord(sessionId).kind
  if (!bot || (teammate && teammate.botId !== bot.id) || exists !== 'missing') {
    return
  }
  runtime.getOrchestrationDb().recordBotConversationActsFor(sessionId, {
    actsFor: teammate ? [botShareAccountAsker(bot, teammate.accountId)] : [...OWNER_ACTS_FOR]
  })
}

/** Whom a chat acts for, as recorded when it was created (`stampHomeChatActsFor`); null when it has
 *  no record and is outside every agent's Home. A Home chat with no record is the owner's: every
 *  build that let a teammate create a Home chat stamped it (agentSession.create since teammates had
 *  their own lists; bot sessions and Home Chats always), so an unrecorded one is a chat the owner
 *  made, or his bot opened, before Orca recorded his. */
export function homeChatActsFor(
  sources: BotConversationActsForSources,
  bots: readonly Pick<Bot, 'folderWorkspaceId'>[],
  root: string
): readonly BotRequestAsker[] | null {
  const recorded = readBotConversationActsFor(sources, root)
  if (recorded) {
    return recorded.actsFor
  }
  const workspaceId =
    getStructuredAgentSessionHost()?.deps.store.getConversation(root)?.location.workspaceId
  return bots.some((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceId)
    ? OWNER_ACTS_FOR
    : null
}

/** By chat id (its /clear root): the teammate's own when Orca's record says it acts for them alone.
 *  Whose, not access: it lists their own chats first, never hides another's. */
export function botShareChatIsTheirs(
  sources: BotConversationActsForSources,
  scope: BotShareCallerScope
): (chatId: string) => boolean {
  return (chatId) => {
    const recorded = readBotConversationActsFor(sources, chatId)
    return recorded !== undefined && shareOwnsChat(recorded.actsFor, scope.accountId)
  }
}

/** Whether a teammate reaches a session: any chat of the shared agent, whoever it is for (rule 1). */
export function botShareReachesSession(
  sources: Pick<OrcaRuntimeService, 'bots'>,
  scope: BotShareCallerScope,
  sessionId: string
): boolean {
  return botOfSession(sources.bots, sessionId)?.id === scope.botId
}

/** Whose empty chat New chat may open again: for the owner, theirs (or one Orca never recorded, as
 *  chats from before records were kept); for a teammate, their own. Never anyone else's. */
export function emptyChatReusableBy(
  sources: BotConversationActsForSources,
  scope: BotShareCallerScope | null
): (chatId: string) => boolean {
  const teammates = scope ? botShareChatIsTheirs(sources, scope) : null
  return (chatId) => {
    if (teammates) {
      return teammates(chatId)
    }
    const recorded = readBotConversationActsFor(sources, chatId)
    return recorded === undefined || actsForOwner(recorded.actsFor)
  }
}

/** The owner's chats, each a teammate's own naming them, by whose Home it falls under: the one place
 *  the desktop and the phone learn whose a chat is. A chat Orca never recorded stays the owner's.
 *  `read` is as `viewer` reads it (`viewerChatId`). */
export function withBotChatPeople<T extends { chats: BotChatTreeChat[] }>(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'> | undefined,
  read: T,
  viewer: BotHomeOf = 'owner'
): T {
  if (!bot?.shares?.some((share) => share.kind === 'account')) {
    return read
  }
  const hostIdOf = (chat: BotChatTreeChat) => hostChatId(chat.chatId, viewer)
  const homes = botHomesOfChats(sources, bot, read.chats.map(hostIdOf))
  return {
    ...read,
    chats: read.chats.map((chat) => {
      const of = homes.get(hostIdOf(chat))
      return of && of !== 'owner' ? { ...chat, person: botChatPerson(bot, of.accountId) } : chat
    })
  }
}
