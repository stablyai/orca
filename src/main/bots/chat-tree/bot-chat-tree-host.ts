// `bots.chatTree`: a bot's chats with the workers each started, built on the bot's host from its own records.
import type { handedAgentRows } from '../../../shared/bots/work/bot-activity-handed-agents'
import type { BotChatTreeWorker } from '../../../shared/bots/chat-tree/bot-chat-tree'
import {
  buildBotChatTree,
  placeBotChatDispatches,
  type BotChatFacts,
  type BotChatHostFacts,
  type BotChatHostTree,
  type BotChatTreeDispatch,
  type BotChatTreeExtra
} from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import { botWorkspaceTasks } from '../../../shared/bots/work/bot-worker-title'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomeOfChat } from '../access/bot-conversation-acts-for'
import { isWorkOf, readWorkPeople } from '../team-share/work-person'
import { chatsSharedWith } from '../team-share/bot-chat-shares'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { hasUnreadSavedChats } from '../../runtime/agent-session/installation/structured-agent-session-host-refusal'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotBackgroundRuns } from '../automations/bot-background-run-records'
import { buildBotChatBase, orderedBaseChats, readBotChatInputs } from './bot-chat-tree-base'
import { workerRecordDispatchIds } from '../work/bot-chat-dispatches'
import { createBotChatTreeIndex, type BotChatTreeIndex } from './bot-chat-tree-index'
import { withFoldableRuns } from '../chats/bot-chat-foldable-runs'
import { overlayBotChats } from './bot-chat-tree-overlay'
import { botChatUnreadForTree, type BotChatUnread } from './bot-chat-tree-rows'
import { workerStatusEvidence, type BotChatTreeWorkerCache } from './bot-chat-tree-worker-cache'
import { createSharedBotBuilds } from '../shared-with-me/shared-bot-builds'
import {
  botStatusRowsByPaneKey,
  readBotHandedAgents,
  runtimeBotActivityHost,
  type BotActivityHost
} from '../work/bot-activity-host'
import {
  createVisibleOriginChatResolver,
  handedAgentsToExtras,
  partitionWorkerChats,
  resolveVisibleWorkspaceOriginChats
} from '../workspaces/bot-workspace-origin-chats'
import type { BotChatTreeParams } from '../../../shared/rpc-contract/bots-params'
import type { Bot } from '../../../shared/bot-types'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { hasPairedServerCards } from '../../runtime/orchestration/db/federation/paired-server-asks-store'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botNewChatOptions, findReusableEmptyBotChat } from '../chats/bot-start-options'
import type { ReusableBotChatOptions } from '../chats/bot-start-options'

export type BotChatTreeHost = BotActivityHost & {
  /** The chat records, which live in the chat host that opens lazily. */
  sessionRecords: () => Promise<AgentSessionRecordReader | null>
  /** Asked when `sessionRecords` gave none: whether that hides saved chats. */
  savedChatsUnread?: () => Promise<boolean>
  db: () => OrchestrationDb
  dispatchWorkers: (dispatchIds: readonly string[]) => Promise<OrchestrationSessionWorker[]>
  backgroundRuns: BotBackgroundRuns
  unreadForTree?: () => BotChatUnread
  /** Keeps each bot's base between reads; without it, every read scans every record on the host. */
  index?: Pick<BotChatTreeIndex, 'base'>
  /** Keeps settled workers between reads; without it, every read re-reads every shown worker. */
  workerCache?: BotChatTreeWorkerCache
  /** Whether a paired server's agent waits on a person to message the bot: its Home row needs you. */
  pairedServerCards?: (botId: string) => boolean
  /** Whose Home a chat's work falls back to once it closes; the owner's without it. */
  homeOfChat?: (bot: Bot, chatId: string) => BotHomeOf
  /** Whether the user deleted the chat this session was part of. */
  chatDeleted?: (sessionId: string) => boolean
  /** The chats and Dispatches the tree is built from, when its reader sees only some. */
  keep?: (
    chats: readonly BotChatHostFacts[],
    dispatches: readonly BotChatTreeDispatch[]
  ) => { chats: BotChatHostFacts[]; dispatches: BotChatTreeDispatch[] }
}

function handedWorker(row: ReturnType<typeof handedAgentRows>[number]): BotChatTreeWorker {
  return {
    key: row.key,
    title: row.title,
    state:
      row.dot === 'permission' || row.dot === 'blocked' || row.dot === 'waiting'
        ? 'needs-you'
        : 'running',
    startedAt: row.at,
    ...(row.workspaceId ? { worktreeId: row.workspaceId } : {}),
    ...(row.paneKey ? { paneKey: row.paneKey } : {}),
    note: 'handed-over',
    ...(row.hostId ? { hostId: row.hostId } : {})
  }
}

async function readBotChatBase(host: BotChatTreeHost, bot: Bot) {
  const store = await host.sessionRecords()
  const inputs = readBotChatInputs(host, bot)
  // The index keeps the base between reads; without one, a read builds it from every record.
  const build = host.index
    ? host.index.base(bot, inputs)
    : buildBotChatBase(
        { db: host.db(), backgroundRuns: host.backgroundRuns },
        store,
        inputs,
        store?.listRecords() ?? []
      )
  return { store, inputs, build }
}

/** Whether it is a chat somebody started with the bot in Orca: no Home, no thread of another app, no
 *  automation's run, group seat or worker. */
export async function isShareableBotChat(
  runtime: OrcaRuntimeService,
  bot: Bot,
  sessionId: string
): Promise<boolean> {
  const { inputs, build } = await readBotChatBase(runtimeBotChatTreeHost(runtime), bot)
  const chat = build.chats.get(build.rootOf(sessionId))
  return (
    chat?.origin === 'side' &&
    !chat.whoseHome &&
    !chat.worker &&
    !isBotGroupMemberSession(chat.chatId) &&
    !inputs.links.some((link) => build.rootOf(link.sessionId) === chat.chatId)
  )
}

/** The bot's newest empty side chat on its agent that is still open (its tab, or none for a
 *  teammate's), so New chat opens it again; `reusable` narrows it to the chats the asker may have. */
export async function openEmptyBotChat(
  host: BotChatTreeHost & ReusableBotChatOptions,
  bot: Bot,
  reusable: (chatId: string, newChatId?: string) => boolean,
  { tabGroupId, newChatId }: { tabGroupId?: string; newChatId?: string }
): Promise<string | null> {
  const { store, inputs, build } = await readBotChatBase(host, bot)
  const tabs = await host.chatTabs(inputs.workspaceId, newChatId ? undefined : tabGroupId)
  const tabbed = new Set(tabs.map((tab) => tab.sessionId))
  const chats = orderedBaseChats(build.chats.values())
  return findReusableEmptyBotChat(chats, tabbed, store, bot, reusable, host, newChatId)
}

export async function readBotChatTree(
  host: BotChatTreeHost,
  params: BotChatTreeParams
): Promise<BotChatHostTree> {
  return (await readBotChatTreeParts(host, params)).tree
}

/**
 * Resolves a single dispatch within one bot's chat tree without loading live worker statuses.
 * Used by archived worker reads to enforce bot scope and deleted-chat checks.
 */
/** Minimal host for `resolveBotPlacedDispatch`: avoids `pairedServerCards` and live terminal reads. */
export function runtimeBotPlacedDispatchHost(runtime: OrcaRuntimeService): BotChatTreeHost {
  return {
    ...runtimeBotActivityHost(runtime),
    sessionRecords: async () => {
      await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
      return readAgentSessionRecordStore()
    },
    db: () => runtime.parts.orchestration.getOrchestrationDb(),
    dispatchWorkers: async () => [],
    backgroundRuns: runtime.parts.bots.lookAround,
    ...(runtime.parts.bots.botChatTreeIndex ? { index: runtime.parts.bots.botChatTreeIndex } : {}),
    chatDeleted: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.deletedChats.hasSession(sessionId) ?? false
  }
}

export async function resolveBotPlacedDispatch(
  host: BotChatTreeHost,
  botId: string,
  dispatchId: string
): Promise<
  | { kind: 'found'; dispatch: BotChatTreeDispatch }
  | { kind: 'chat_deleted' }
  | { kind: 'not_found' }
  | { kind: 'bot_not_found' }
> {
  const bot = host.bots().find((entry) => entry.id === botId)
  if (!bot) {
    return { kind: 'bot_not_found' }
  }
  const { build } = await readBotChatBase(host, bot)
  const dispatch = build.placement.dispatches().find((entry) => entry.id === dispatchId)
  if (!dispatch) {
    return { kind: 'not_found' }
  }
  if (dispatch.workerSessionId && host.chatDeleted?.(dispatch.workerSessionId)) {
    return { kind: 'chat_deleted' }
  }
  return { kind: 'found', dispatch }
}

/** The tree with what it was built from: every Dispatch placed under its chat, each worker chat
 *  omitted from `tree.chats` because it lists only as a worker row, and each session's chat. */
export type BotChatTreeParts = {
  tree: BotChatHostTree
  unreadWorkerIds?: ReadonlySet<string>
  /** Chats of finished automation runs that had nothing to report; a page read has none. */
  quietRunChatIds?: ReadonlySet<string>
  placed: ReturnType<typeof placeBotChatDispatches>
  workerChats: readonly BotChatFacts[]
  rootOf: (sessionId: string) => string
}

export async function readBotChatTreeParts(
  host: BotChatTreeHost,
  params: BotChatTreeParams
): Promise<BotChatTreeParts> {
  const bots = host.bots()
  host.workerCache?.keepBots(bots.map((entry) => entry.id))
  const bot = bots.find((entry) => entry.id === params.botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const { store, inputs, build } = await readBotChatBase(host, bot)
  // Asked before the reads below: another request may open the store while they run.
  const chatsUnread = !store && (await host.savedChatsUnread?.())
  const { rootOf } = build
  const tabs = await host.chatTabs(inputs.workspaceId).catch(() => [])
  const handedWorkspaces =
    (params.chatId === undefined && (await host.handedWorktreeIds?.(bot).catch(() => null))) ||
    new Set<string>()
  const statusRows = host.statusRows()
  const rowByPaneKey = botStatusRowsByPaneKey(host, statusRows, handedWorkspaces)
  // A thread the bot started on its own is new until first opened anywhere (opening marks its link);
  // the same rule as the bot row's count, so the count and what its click opens agree.
  const everyChat = overlayBotChats(orderedBaseChats(build.chats.values()), inputs, {
    rowByPaneKey,
    isUnread: host.unreadForTree?.(),
    tabTitles: new Map(
      tabs.flatMap((tab) => (tab.title ? [[rootOf(tab.sessionId), tab.title] as const] : []))
    ),
    tabbed: new Set(tabs.map((tab) => rootOf(tab.sessionId))),
    unseen: new Set(
      inputs.links.flatMap((link) =>
        link.bot?.kind === 'bot' && link.seenAt === null ? [rootOf(link.sessionId)] : []
      )
    )
  })
  const everyDispatch = build.placement.dispatches()
  const { chats, dispatches } = host.keep?.(everyChat, everyDispatch) ?? {
    chats: everyChat,
    dispatches: everyDispatch
  }
  const homeOfChat = host.homeOfChat
  const everyPlaced = placeBotChatDispatches(
    chats,
    dispatches,
    homeOfChat && ((chatId) => homeOfChat(bot, chatId))
  )
  // A deleted chat's worker row could open nothing; the workspace it ran in stays where it was.
  const placed = everyPlaced.filter(
    ({ dispatch }) => !(dispatch.workerSessionId && host.chatDeleted?.(dispatch.workerSessionId))
  )
  const { shown: shownChats, hidden: workerChats } = partitionWorkerChats(chats, placed, build)
  const page =
    params.chatId !== undefined
      ? {
          // A /clear successor names its chat by the session it runs now.
          chatId: rootOf(params.chatId),
          ...(params.finishedAfter ? { after: params.finishedAfter } : {})
        }
      : undefined
  // Handed-over agents, under the chat that took them over, else Home.
  const extras: BotChatTreeExtra[] = []
  // Unreadable worker records must not hide the chats.
  const dispatchIds = workerRecordDispatchIds(shownChats, placed, extras, page)
  let unreadWorkerIds: ReadonlySet<string> | undefined
  const workers: OrchestrationSessionWorker[] = await (
    host.workerCache
      ? host.workerCache.read(
          {
            botId: bot.id,
            dispatchIds,
            settled: new Set(
              placed.flatMap((entry) => (entry.dispatch.settled ? [entry.dispatch.id] : []))
            ),
            evidenceOf: workerStatusEvidence(statusRows),
            source: host.db()
          },
          host.dispatchWorkers
        )
      : host.dispatchWorkers(dispatchIds)
  ).catch((error: unknown) => {
    unreadWorkerIds = new Set(dispatchIds)
    console.error('[bots] failed to read workers for the chats tree:', error)
    return []
  })

  // A page read is one chat's finished workers: handed-over agents only ever run.
  if (!page) {
    // The bot's own workers by every pane they show under: a chat worker's record names none, so its
    // session's status pane counts too, read or not.
    const own = build.placement.creatorKeys()
    const placedPanes = new Set([
      ...workers.flatMap((worker) => (worker.paneKey ? [worker.paneKey] : [])),
      ...own.panes,
      ...own.sessions.map(chatPaneKey)
    ])
    const handedAgents = await readBotHandedAgents(host, bot, rowByPaneKey, handedWorkspaces)
    const resolveOrigin = createVisibleOriginChatResolver(
      shownChats,
      workerChats,
      everyPlaced,
      rootOf
    )
    extras.push(...handedAgentsToExtras(handedAgents, placedPanes, resolveOrigin, handedWorker))
  }
  const built = buildBotChatTree({
    chats: shownChats,
    placed,
    workers: new Map(workers.map((w): [string, OrchestrationSessionWorker] => [w.dispatchId, w])),
    workspacePlaced: everyPlaced,
    extras,
    homeWorkspaceIds: [...handedWorkspaces],
    workspaceOriginChats:
      params.chatId === undefined
        ? resolveVisibleWorkspaceOriginChats(
            host.workspaceOriginChats?.(bot, handedWorkspaces),
            shownChats,
            workerChats,
            everyPlaced,
            rootOf
          )
        : undefined,
    page
  })
  const tree = host.pairedServerCards?.(bot.id)
    ? {
        ...built,
        chats: built.chats.map((chat) =>
          chat.origin === 'home' && !chat.closed
            ? { ...chat, live: 'needs-you' as const, waitsOnBackground: undefined }
            : chat
        )
      }
    : built
  const folded = page ? undefined : await withFoldableRuns(tree.chats, inputs, build, store)
  return {
    // `placed`, not `everyPlaced`: a deleted chat's title is gone with it. A page reads one chat only.
    tree: {
      ...tree,
      ...(folded
        ? {
            chats: folded.chats,
            workspaceTasks: botWorkspaceTasks(placed, host.workspaceExists)
          }
        : {}),
      ...(chatsUnread ? { chatsUnread } : {})
    },
    quietRunChatIds: folded?.quietRunChatIds,
    placed,
    workerChats,
    rootOf,
    unreadWorkerIds
  }
}

const sharedTreeBuilds = createSharedBotBuilds<BotChatTreeParts>()

/** The tree's host for a Member, held to what is theirs or in a chat shared with them before
 *  anything is placed, paged or counted;
 *  a worker of theirs under somebody else's chat lists under their Home. */
function memberTreeHost(
  runtime: OrcaRuntimeService,
  member: { accountId: string }
): BotChatTreeHost {
  return {
    ...runtimeBotChatTreeHost(runtime),
    keep: (chats, dispatches) => {
      const people = readWorkPeople(runtime, {
        chats,
        dispatchIds: dispatches.map((dispatch) => dispatch.id)
      })
      const isTheirs = (chatId: string | null) =>
        isWorkOf(people.chats.get(chatId ?? '') ?? 'owner', member)
      const sharedIds = chatsSharedWith(
        runtime,
        chats.map((chat) => chat.chatId),
        member
      )
      // A closed chat's workers list under the reader's Home, where only their own belong.
      const open = new Set(chats.flatMap((chat) => (chat.closed ? [] : [chat.chatId])))
      const inShared = (chatId: string | null) =>
        chatId !== null && sharedIds.has(chatId) && open.has(chatId)
      const rootOf = createChatOrcaSessionIdResolver()
      const sharedWorkers = new Set(
        dispatches.flatMap(({ chatId, workerSessionId }) =>
          workerSessionId && inShared(chatId) ? [rootOf(workerSessionId)] : []
        )
      )
      return {
        chats: chats.filter(
          ({ chatId }) => isTheirs(chatId) || sharedIds.has(chatId) || sharedWorkers.has(chatId)
        ),
        dispatches: dispatches.filter(({ id, chatId }) => {
          const person = people.dispatches.get(id)
          return inShared(chatId) || (person ? isWorkOf(person, member) : isTheirs(chatId))
        })
      }
    },
    homeOfChat: () => member,
    // The owner's: handed-over workspaces, here and on paired servers, and those servers' cards; and a cache pruned to one reader's workers.
    handedWorktreeIds: undefined,
    pairedHandedAgents: undefined,
    workspaceOriginChats: undefined,
    pairedServerCards: undefined,
    workerCache: undefined
  }
}

/** A full read is shared by every caller asking at once; a page read is one caller's own. */
export function readSharedBotChatTreeParts(
  runtime: OrcaRuntimeService,
  params: BotChatTreeParams,
  /** A team Member, whose tree holds only what they see. */
  member?: { accountId: string }
): Promise<BotChatTreeParts> {
  const host = member ? memberTreeHost(runtime, member) : runtimeBotChatTreeHost(runtime)
  const key = member ? `${params.botId}\0${member.accountId}` : params.botId
  return params.chatId === undefined
    ? sharedTreeBuilds(runtime, key, () => readBotChatTreeParts(host, params))
    : readBotChatTreeParts(host, params)
}

export function runtimeBotChatTreeHost(
  runtime: OrcaRuntimeService
): BotChatTreeHost & ReusableBotChatOptions {
  return {
    ...runtimeBotActivityHost(runtime),
    sessionRecords: async () => {
      await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
      return readAgentSessionRecordStore()
    },
    savedChatsUnread: hasUnreadSavedChats,
    db: () => runtime.parts.orchestration.getOrchestrationDb(),
    dispatchWorkers: async (dispatchIds) => {
      const { readDispatchWorkers } =
        await import('../../runtime/rpc/methods/orchestration/worker/session-workers-method')
      return readDispatchWorkers(runtime, dispatchIds, { lostTerminalsEnded: true })
    },
    backgroundRuns: runtime.parts.bots.lookAround,
    unreadForTree: () => botChatUnreadForTree(runtime.parts.events),
    ...(runtime.parts.bots.botChatTreeIndex ? { index: runtime.parts.bots.botChatTreeIndex } : {}),
    workerCache: runtime.parts.bots.botChatTreeWorkers,
    pairedServerCards: (botId) =>
      hasPairedServerCards(runtime.parts.orchestration.getOrchestrationDb(), botId),
    homeOfChat: (bot, chatId) => botHomeOfChat(runtime, bot, chatId),
    chatDeleted: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.deletedChats.hasSession(sessionId) ?? false,
    ...botNewChatOptions(() => runtime.parts.host.requireStore().getSettings()),
    fellBackToAsk: (chatId) =>
      getStructuredAgentSessionHost()?.firstStartFellBackToAsk(chatId) ?? false
  }
}

/** The runtime's one chat-tree index: fed by the record store's commits and the database's Dispatch
 *  changes, it tells the runtime's notices which bots each change concerns. */
export function runtimeBotChatTreeIndex(runtime: OrcaRuntimeService): BotChatTreeIndex {
  const activity = runtimeBotActivityHost(runtime)
  return createBotChatTreeIndex({
    bots: () => runtime.parts.bots.records.list(),
    records: readAgentSessionRecordStore,
    db: () => runtime.parts.orchestration.getOrchestrationDb(),
    backgroundRuns: runtime.parts.bots.lookAround,
    inputs: (bot) => readBotChatInputs(activity, bot),
    changed: (scope) => runtime.parts.bots.notifyBotsChanged(scope),
    // Full checks wait for a host with nothing working.
    idle: () =>
      !(runtime.parts.host.getAgentStatusSnapshotFn?.() ?? []).some(
        (row) => row.state === 'working'
      )
  })
}
