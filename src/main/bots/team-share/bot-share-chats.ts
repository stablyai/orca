// A teammate's chats on a shared agent: they reach every one of its chats (teammate-rules.ts, rule 1);
// whose a chat is (whom it acts for) decides only how it lists, never whether they may read it.
import type { BotRequestPerson } from '../../../shared/bots/bot-acts-for'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OWNER_ACTS_FOR } from '../../../shared/bots/bot-acts-for'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { tabListTeammate, teammateTabListKey, type TabPerson } from './teammate-rules'
import type { Bot } from '../../../shared/bot-types'
import type { BotChatTreeChat, BotChatWhose } from '../../../shared/bots/bot-chat-tree'
import {
  botChatOfPick,
  botChatPerson,
  botChatPickOfParam
} from '../../../shared/bots/bot-chat-people'
import {
  botHomePlaceholderAccount,
  botSharePersonName,
  sameBotHome,
  type BotHomeOf
} from '../../../shared/bots/bot-home-of'
import { NO_HOME_CHAT_ID } from '../../../shared/bots/bot-chat-tree-model'
import { hostChatId } from '../bot-chat-tree-viewer'
import type {
  BotShareCallerScope,
  RpcCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import type { RpcContext } from '../../runtime/rpc/core'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botOfSession } from '../bot-session-tabs'
import { actingShareScopeOf } from './teammate-view-caller'
import {
  readBotConversationActsFor,
  type BotConversationActsForSources
} from '../bot-conversation-acts-for'
import { chatWorkPerson, isWorkOf, readWorkPeople, type WorkPerson } from './work-person'

export function botShareScopeOf(
  context: Pick<RpcContext, 'callerScope'>
): BotShareCallerScope | null {
  return context.callerScope?.kind === 'bot-share' ? context.callerScope : null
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

/** Whom a person's new chat acts for, written as it is created, before it starts: in an agent's
 *  Home, the owner for his own and a teammate (as their share row names them now) for theirs; in any
 *  other workspace, a teammate's alone (that one list's chats are the owner's otherwise). It is the
 *  one stamp its tab's person, and whose the work it starts is (`dispatchStarterOf`), are read from.
 *  Written only for a chat that does not exist yet: attaching to one that does (an old owner chat
 *  with no record included) never names whose it is. */
export function stampHomeChatActsFor(
  runtime: Pick<OrcaRuntimeService, 'bots' | 'getOrchestrationDb'>,
  workspaceId: string,
  sessionId: string,
  person: TabPerson,
  /** Someone viewing `person`'s workspace: the chat is theirs, its tab stays in that list. */
  author?: ChatAuthor
): void {
  const bots = runtime.bots.list()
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
  runtime.getOrchestrationDb().recordBotConversationActsFor(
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
          actsFor: teammate ? [botShareAccountAsker(bot, teammate.accountId)] : [...OWNER_ACTS_FOR]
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
  runtime: Pick<OrcaRuntimeService, 'bots' | 'getOrchestrationDb'>,
  workspaceId: string,
  sessionId: string,
  starter: string
): void {
  if (starter === 'owner') {
    stampHomeChatActsFor(runtime, workspaceId, sessionId, 'owner')
    return
  }
  const accountId = starter.startsWith('account:') ? starter.slice('account:'.length) : ''
  const bots = runtime.bots.list()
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
 *  Whose, not access: it lists their own chats first, never hides another's. */
export function botShareChatIsTheirs(
  sources: BotConversationActsForSources,
  scope: BotShareCallerScope
): (chatId: string) => boolean {
  // A view of the owner's own workspace reads his chats, as a view of a teammate's reads theirs.
  const reader: BotHomeOf = scope.viewsOwnerList ? 'owner' : { accountId: scope.accountId }
  return (chatId) => isWorkOf(chatWorkPerson(readBotConversationActsFor(sources, chatId)), reader)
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
 *  chats from before records were kept); for a teammate, their own. Never anyone else's, and never
 *  one started in someone else's list. */
export function emptyChatReusableBy(
  sources: BotConversationActsForSources,
  scope: BotShareCallerScope | null
): (chatId: string) => boolean {
  const teammates = scope ? botShareChatIsTheirs(sources, scope) : null
  return (chatId) => {
    const recorded = readBotConversationActsFor(sources, chatId)
    // One started in another person's list stays there: New chat in their own never reopens it.
    if (recorded?.listHolder !== undefined) {
      return false
    }
    if (teammates) {
      return teammates(chatId)
    }
    return isWorkOf(chatWorkPerson(recorded), 'owner')
  }
}

/** What the host tree knows of each chat beyond the rows it sends, by host chat id: whose Home it is,
 *  and every Dispatch placed under it (the sent rows keep only the newest finished ones). */
export type BotChatHostWork = {
  homes: ReadonlyMap<string, BotHomeOf>
  dispatches: ReadonlyMap<string, readonly string[]>
}

/** Each chat's and worker's person (`readWorkPeople`, the one rule an agent's status reads too): a
 *  teammate's chat names them, a chat for several people or someone Orca cannot name is `noOne`, a
 *  worker whose Run another person started says whose (`whose`), and `workPeople` names everyone else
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
  const named = (person: WorkPerson): BotChatWhose =>
    person === 'owner' || person === 'no-one' ? person : botChatPerson(bot, person.accountId)
  return {
    ...read,
    chats: read.chats.map((chat) => {
      const person = people.chats.get(hostIdOf(chat)) ?? 'owner'
      const runOf = (dispatchId: string) => {
        const run = people.dispatches.get(dispatchId)
        return run && !sameWorkPerson(run, person) ? run : null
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
          others.set(run === 'owner' || run === 'no-one' ? run : run.accountId, run)
        }
      }
      const whose = named(person)
      return {
        ...chat,
        ...(typeof whose === 'object' ? { person: whose } : {}),
        ...(whose === 'no-one' ? { noOne: true as const } : {}),
        ...(others.size > 0 ? { workPeople: [...others.values()].map(named) } : {}),
        running: workers(chat.running),
        finished: workers(chat.finished)
      }
    })
  }
}

function sameWorkPerson(a: WorkPerson, b: WorkPerson): boolean {
  return a === 'no-one' || b === 'no-one' ? a === b : sameBotHome(a, b)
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
