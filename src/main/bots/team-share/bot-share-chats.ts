// A teammate's chats on a shared agent: they reach every one of its chats, a team's Member their own alone
// (teammate-rules.ts, rule 1); whose a chat is (whom it acts for) also decides how it lists.
import type { BotRequestPerson } from '#shared/bots/access/bot-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  actsForOwner,
  OWNER_ACTS_FOR,
  soleTeammateOfActsFor
} from '#shared/bots/access/bot-acts-for'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { tabListTeammate, teammateTabListKey, type TabPerson } from './teammate-rules'
import type { Bot } from '#shared/bot-types'
import type { BotChatTreeChat, BotChatWhose } from '#shared/bots/chat-tree/bot-chat-tree'
import {
  botChatOfPick,
  botChatPerson,
  botChatPickOfParam
} from '#shared/bots/chats/bot-chat-people'
import {
  botHomeKey,
  botHomeOfSession,
  botHomePlaceholderAccount,
  botShareGivenName,
  sameBotHome,
  type BotHomeOf
} from '#shared/bots/chats/bot-home-of'
import { NO_HOME_CHAT_ID } from '#shared/bots/chat-tree/bot-chat-tree-model'
import { hostChatId } from '../chat-tree/bot-chat-tree-viewer'
import type {
  BotShareCallerScope,
  RpcCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import type { RpcContext } from '../../runtime/rpc/core'
import type { RuntimeBotsPart } from '../../runtime/agent-session/runtime-bots-part'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { botOfSession } from '../chats/bot-session-tabs'
import type { BotShareRoles } from './bot-share-roles'
import { actingShareScopeOf } from './teammate-view-caller'
import { isInChatSharedWith, readBotChatSharedWith } from './bot-chat-shares'
import {
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../access/bot-conversation-acts-for'
import {
  chatWorkPerson,
  isWorkOf,
  readWorkPeople,
  workPersonOfSession,
  type WorkPerson
} from './work-person'

export function botShareScopeOf(
  context: Pick<RpcContext, 'callerScope'>
): BotShareCallerScope | null {
  return context.callerScope?.kind === 'bot-share' ? context.callerScope : null
}

/** Whether this person reads every chat of the bot, asked here alone: else their own and those shared
 *  with them. */
export const readsAllChats = (scope: Pick<BotShareCallerScope, 'member'>): boolean => !scope.member

/** A Member, who sees their own chats and those shared with them; undefined for anyone who
 *  sees them all. */
export function botShareMemberOf(
  context: Pick<RpcContext, 'callerScope'>
): { accountId: string } | undefined {
  const scope = botShareScopeOf(context)
  return scope && !readsAllChats(scope) ? { accountId: scope.accountId } : undefined
}

/** For ids only their handler can place, as a pairing's: a teammate's call may name only the shared
 *  agent's. An id of no agent is left to the handler. */
export function holdToSharedAgent(
  context: Pick<RpcContext, 'callerScope'>,
  botId: string | undefined
): void {
  const scope = botShareScopeOf(context)
  if (scope && botId !== undefined && botId !== scope.botId) {
    throw new Error('method_not_found')
  }
}

/** Whose Home a call's chat work lands in: a teammate's own, the owner's on their view of his
 *  workspace, and the owner's for anyone else. */
export function callerBotHome(context: Pick<RpcContext, 'callerScope'>): BotHomeOf {
  const scope = botShareScopeOf(context)
  return scope && !scope.viewsOwnerList ? { accountId: scope.accountId } : 'owner'
}

/** The teammate who acts on a call (`botShareScopeOf`'s; on a view of someone's workspace its
 *  viewer, none for the owner, who acts as himself): for who did it and whose marks move, never for
 *  which list it reads. */
export function actingTeammateOf(
  context: Pick<RpcContext, 'callerScope'>
): BotShareCallerScope | null {
  return actingShareScopeOf(context.callerScope)
}

/** For a connector saved at the end of a long wait: its teammate may have lost the right meanwhile. */
export function requireStillFullAccess(context: Pick<RpcContext, 'callerScope' | 'runtime'>): void {
  const teammate = actingTeammateOf(context)
  if (teammate && context.runtime.parts.bots.records.shareRoles.accessOf(teammate) !== 'full') {
    throw new Error('denied')
  }
}

/** Ends a sign-in this call started, once the teammate who called may no longer change the agent;
 *  nothing for the owner's own. */
export function endSignInWithAccess(
  context: Pick<RpcContext, 'callerScope' | 'runtime'>,
  signIn: Parameters<BotShareRoles['endWithAccess']>[1]
): void {
  const teammate = actingTeammateOf(context)
  if (teammate) {
    context.runtime.parts.bots.records.shareRoles.endWithAccess(teammate, signIn)
  }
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
    name: botShareGivenName(bot, accountId),
    workspaceId: null,
    role: 'member'
  }
}

/** Whom a person's new chat acts for, written as it is created, before it starts: in an agent's
 *  Home, the owner for his own and a teammate (as their share row names them now) for theirs; in any
 *  other workspace, a teammate's alone (that one list's chats are the owner's otherwise). It is the
 *  one stamp its tab's person, and whose the work it starts is (`dispatchStarterOf`), are read from.
 *  Written only for a chat that does not exist yet: attaching to one that does (an old owner chat
 *  with no record included) never names whose it is. */
export function stampHomeChatActsFor(
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    }
  },
  workspaceId: string,
  sessionId: string,
  person: TabPerson,
  /** Someone viewing `person`'s workspace: the chat is theirs, its tab stays in that list. */
  author?: ChatAuthor
): void {
  const bots = runtime.parts.bots.records.list()
  const teammate = person === 'owner' ? null : tabListTeammate(person)
  const home = bots.find((entry) => folderWorkspaceKey(entry.folderWorkspaceId) === workspaceId)
  // Outside a Home, the agent of whoever starts it: the teammate whose list, or the viewer of his.
  const agentId = teammate?.botId ?? (author !== 'owner' ? author?.botId : undefined)
  const bot = home ?? bots.find((entry) => entry.id === agentId)
  if (!bot || (teammate && teammate.botId !== bot.id) || (!teammate && author === 'owner')) {
    return
  }
  // Only a new chat takes a stamp; the store is read once a Home claims it.
  if (
    getStructuredAgentSessionHost()?.deps.store.selectWritableRecord(sessionId).kind !== 'missing'
  ) {
    return
  }
  runtime.parts.orchestration
    .getOrchestrationDb()
    .botConversationActsFor.recordBotConversationActsFor(
      sessionId,
      author
        ? {
            actsFor:
              author === 'owner'
                ? [...OWNER_ACTS_FOR]
                : [botShareAccountAsker(bot, author.accountId)],
            // A Home's list; any other workspace has one, the host's.
            ...(home ? { listHolder: person } : {})
          }
        : {
            actsFor: teammate
              ? [botShareAccountAsker(bot, teammate.accountId)]
              : [...OWNER_ACTS_FOR]
          }
    )
}

/** Whom a new chat is by when that is not whose list it lands in; a teammate in the owner's list
 *  names their agent too, which a workspace outside its Home doesn't. */
export type ChatAuthor = 'owner' | { accountId: string; botId?: string }

/** A call's `ChatAuthor`: whoever views someone else's workspace: the owner or a teammate viewing a
 *  teammate's, a teammate viewing the owner's. */
export function chatAuthorOf(scope: RpcCallerScope | undefined): ChatAuthor | undefined {
  if (scope?.kind !== 'bot-share') {
    return undefined
  }
  return scope.viewsOwnerList ? { accountId: scope.accountId, botId: scope.botId } : scope.viewedBy
}

/** A worker chat's stamp, written as it is created (`stampHomeChatActsFor`), from its Run's starter
 *  (`starter_person`), never its tab: outside a Home a teammate's worker takes the host's one list
 *  and is still theirs. A starter Orca cannot name records nothing, so it never reads as the owner. */
export function stampWorkerChatActsFor(
  runtime: {
    parts: {
      bots: Pick<RuntimeBotsPart, 'records'>
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    }
  },
  workspaceId: string,
  sessionId: string,
  starter: string
): void {
  if (starter === 'owner') {
    stampHomeChatActsFor(runtime, workspaceId, sessionId, 'owner')
    return
  }
  const accountId = starter.startsWith('account:') ? starter.slice('account:'.length) : ''
  const bots = runtime.parts.bots.records.list()
  const agent =
    bots.find((bot) => folderWorkspaceKey(bot.folderWorkspaceId) === workspaceId) ??
    bots.find((bot) =>
      bot.shares?.some((share) => share.kind === 'account' && share.accountId === accountId)
    )
  if (accountId && agent) {
    stampHomeChatActsFor(
      runtime,
      workspaceId,
      sessionId,
      teammateTabListKey({ botId: agent.id, accountId })
    )
  }
}

/** By chat id (its /clear root): the teammate's own when Orca's record says it acts for them alone.
 *  Whose, not access (`botShareReachesSession`). */
export function botShareChatIsTheirs(
  sources: BotConversationActsForSources,
  scope: BotShareCallerScope
): (chatId: string) => boolean {
  // A view of the owner's own workspace reads his chats, as a view of a teammate's reads theirs.
  const reader: BotHomeOf = scope.viewsOwnerList ? 'owner' : { accountId: scope.accountId }
  return (chatId) => isWorkOf(chatWorkPerson(readBotConversationActsFor(sources, chatId)), reader)
}

/** Whether a chat is the caller's to see (rule 1): a Member's own and those shared with them, each with
 *  its workers' chats, and a worker's they started; anyone else sees them all. */
export function botShareSeesChat(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  sessionId: string
): boolean {
  if (readsAllChats(scope)) {
    return true
  }
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === scope.botId)
  const homeOf = bot && botHomeOfSession(bot, sessionId, createChatOrcaSessionIdResolver())
  const { accountId } = scope
  return (
    isWorkOf(homeOf ?? workPersonOfSession(runtime, sessionId), { accountId }) ||
    (!homeOf && isInChatSharedWith(runtime, sessionId, accountId))
  )
}

/** The agents a Member sees, by pane: the chats they see (they have no terminals); undefined for anyone
 *  who sees them all, so nothing is filtered. */
export function agentsSeenBy({
  callerScope,
  runtime
}: Pick<RpcContext, 'callerScope' | 'runtime'>): ((paneKey: string) => boolean) | undefined {
  if (callerScope?.kind !== 'bot-share' || readsAllChats(callerScope)) {
    return undefined
  }
  return (paneKey) => {
    const sessionId = chatPaneKeySessionId(paneKey)
    return sessionId !== null && botShareSeesChat(runtime, callerScope, sessionId)
  }
}

/** Whether a teammate reaches a session: any chat of the shared agent they see (rule 1). */
export function botShareReachesSession(
  runtime: RpcContext['runtime'],
  scope: BotShareCallerScope,
  sessionId: string
): boolean {
  return (
    botOfSession(runtime.parts.bots.records, sessionId)?.id === scope.botId &&
    botShareSeesChat(runtime, scope, sessionId)
  )
}

/** Whose empty chat New chat may open again: one that acts for its opener alone, since reopening
 *  it keeps acting for whom it was made. For the owner (and a view of his list), his own or one Orca
 *  never recorded (chats from before records were kept); for a teammate, theirs alone. Never one
 *  started in someone else's list. */
export function emptyChatReusableBy(
  sources: BotConversationActsForSources,
  scope: BotShareCallerScope | null
): (chatId: string, newChatId?: string) => boolean {
  const teammate = scope && !scope.viewsOwnerList ? scope.accountId : null
  return (chatId, newChatId) => {
    const recorded = readBotConversationActsFor(sources, chatId)
    // One started in another person's list stays there: New chat in their own never reopens it.
    if (recorded?.listHolder !== undefined || recorded?.newChatId !== newChatId) {
      return false
    }
    if (teammate) {
      return recorded !== undefined && soleTeammateOfActsFor(recorded.actsFor) === teammate
    }
    return !recorded || actsForOwner(recorded.actsFor)
  }
}

/** What the host tree knows of each chat beyond the rows it sends, by host chat id: whose Home it is,
 *  and every Dispatch placed under it (the sent rows keep only the newest finished ones). */
export type BotChatHostWork = {
  homes: ReadonlyMap<string, BotHomeOf>
  dispatches: ReadonlyMap<string, readonly string[]>
}

/** Each chat's and worker's person (`readWorkPeople`, the one rule an agent's status reads too): a
 *  teammate's chat names them, every other chat is the owner's, a worker whose Run another person started says whose (`whose`), and `workPeople` names everyone else
 *  with a worker under the chat, sent or not. The one place the desktop and the phone learn whose a
 *  chat is. `read` is as `viewer` reads it (`viewerChatId`). */
export function withBotChatPeople<T extends { chats: BotChatTreeChat[] }>(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'> | undefined,
  read: T,
  viewer: BotHomeOf = 'owner',
  work: BotChatHostWork = { homes: new Map(), dispatches: new Map() }
): T {
  if (!bot?.shares?.some((share) => share.kind === 'account')) {
    return read
  }
  const hostIdOf = (chat: BotChatTreeChat) => hostChatId(chat.chatId, viewer)
  const homeOf = (hostId: string): BotHomeOf | undefined => {
    const placeholder = botHomePlaceholderAccount(hostId)
    return (
      work.homes.get(hostId) ??
      (placeholder !== null
        ? { accountId: placeholder }
        : hostId === NO_HOME_CHAT_ID
          ? 'owner'
          : undefined)
    )
  }
  const sentDispatches = (chat: BotChatTreeChat) =>
    [...chat.running, ...chat.finished].flatMap((worker) => worker.dispatchId ?? [])
  const people = readWorkPeople(sources, {
    chats: read.chats.map((chat) => {
      const whoseHome = homeOf(hostIdOf(chat))
      return { chatId: hostIdOf(chat), ...(whoseHome ? { whoseHome } : {}) }
    }),
    dispatchIds: [
      ...new Set(
        read.chats.flatMap((chat) => [
          ...sentDispatches(chat),
          ...(work.dispatches.get(hostIdOf(chat)) ?? [])
        ])
      )
    ]
  })
  const shared = readBotChatSharedWith(sources, bot, read.chats.map(hostIdOf))
  const named = (person: WorkPerson): BotChatWhose =>
    person === 'owner' ? person : botChatPerson(bot, person.accountId)
  return {
    ...read,
    chats: read.chats.map((chat) => {
      const person = people.chats.get(hostIdOf(chat)) ?? 'owner'
      const runOf = (dispatchId: string) => {
        const run = people.dispatches.get(dispatchId)
        return run && !sameBotHome(run, person) ? run : null
      }
      const workers = (list: BotChatTreeChat['running']) =>
        list.map((worker) => {
          const run = worker.dispatchId ? runOf(worker.dispatchId) : null
          return run ? { ...worker, whose: named(run) } : worker
        })
      const others = new Map<string, WorkPerson>()
      for (const id of [...sentDispatches(chat), ...(work.dispatches.get(hostIdOf(chat)) ?? [])]) {
        const run = runOf(id)
        if (run) {
          others.set(botHomeKey(run), run)
        }
      }
      const whose = named(person)
      const sharedWith = shared.get(hostIdOf(chat))
      return {
        ...chat,
        ...(typeof whose === 'object' ? { person: whose } : {}),
        ...(sharedWith ? { sharedWith } : {}),
        ...(others.size > 0 ? { workPeople: [...others.values()].map(named) } : {}),
        running: workers(chat.running),
        finished: workers(chat.finished)
      }
    })
  }
}

/** A search's narrowing to one person's chats and workers (`person` as `BotChatSearch` takes it;
 *  absent, all), by the same naming the list reads, so the limit counts only theirs. */
export function botChatsOfPerson(
  sources: BotConversationActsForSources,
  bot: Pick<Bot, 'shares'> | undefined,
  viewer: BotHomeOf,
  person: string | null | undefined,
  work?: BotChatHostWork
): (chats: BotChatTreeChat[]) => BotChatTreeChat[] {
  const pick = botChatPickOfParam(person)
  return (chats) =>
    pick.kind === 'everyone'
      ? chats
      : withBotChatPeople(sources, bot, { chats }, viewer, work).chats.flatMap(
          (chat) => botChatOfPick(pick, chat) ?? []
        )
}
