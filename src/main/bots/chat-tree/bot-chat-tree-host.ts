// `bots.chatTree`: a bot's chats with the workers each started, built on the bot's host from its own records.
import type { handedAgentRows } from '../../../shared/bots/work/bot-activity-handed-agents'
import type { BotChatTreeWorker } from '../../../shared/bots/chat-tree/bot-chat-tree'
import {
  activeBotChatWorkerState,
  type BotChatRow,
  type BotChatWorker
} from '#shared/bots/chats/bot-chat-row'
import {
  botChatTreeDispatchWorker,
  buildBotChatTree,
  placeBotChatDispatches,
  type BotChatFacts,
  type BotChatHostTree,
  type BotChatTreeDispatch,
  type BotChatTreeExtra
} from '#shared/bots/chat-tree/bot-chat-tree-model'
import { botWorkspaceTasks } from '../../../shared/bots/work/bot-worker-title'
import type { BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { botHomesOfChats } from '../access/bot-conversation-acts-for'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { projectServerOwnedWorker } from '../work/bot-work-server-owned-worker'
import type { OrchestrationSessionWorker } from '../../../shared/orchestration-session-workers'
import {
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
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
  homesOfChats?: (bot: Bot, chatIds: readonly string[]) => ReadonlyMap<string, BotHomeOf>
  /** Whether the user deleted the chat this session was part of. */
  chatDeleted?: (sessionId: string) => boolean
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

/** The tree and CLI agree on where work moves when its original chat closes. */
async function placeWorkers(
  host: BotChatTreeHost,
  bot: Bot,
  chats: Parameters<typeof placeBotChatDispatches>[0],
  dispatches: BotChatTreeDispatch[]
) {
  const closed = new Map(chats.map((chat) => [chat.chatId, chat.closed]))
  const moved = new Set<string>()
  const remote: string[] = []
  for (const dispatch of dispatches) {
    if (
      bot.shares?.length &&
      dispatch.chatId &&
      (!closed.has(dispatch.chatId) || (closed.get(dispatch.chatId) && !dispatch.settled))
    ) {
      moved.add(dispatch.chatId)
    }
    if (!dispatch.settled && dispatch.serverEnvironmentId) {
      remote.push(dispatch.id)
    }
  }
  const homes = moved.size ? host.homesOfChats?.(bot, [...moved]) : undefined
  const homeOf = (id: string): BotHomeOf => homes?.get(id) ?? 'owner'
  if (!remote.length) {
    return placeBotChatDispatches(chats, dispatches, homeOf)
  }
  // A paired server's worker has no local session. The reader has its last report and its asks.
  const rows = await orchestrationReader()
    .read(host.db(), 'serverOwnedWorkerRows', { dispatchIds: remote })
    .catch(() => [])
  const byId = new Map(rows.map((row) => [row.dispatch_id, row]))
  const refreshed = dispatches.map((dispatch): BotChatTreeDispatch => {
    const row = byId.get(dispatch.id)
    if (!row) {
      return dispatch
    }
    const { state, settledAt } = projectServerOwnedWorker(row, null)
    if (state !== 'working' && state !== 'unverifiable') {
      return {
        ...dispatch,
        settled: true,
        failed: state === 'failed',
        at: settledAt ?? dispatch.at
      }
    }
    return {
      ...dispatch,
      serverState: row.asking_bot ? 'asking-bot' : state === 'working' ? 'running' : 'unreachable'
    }
  })
  return placeBotChatDispatches(chats, refreshed, homeOf)
}

export async function withActiveBotChatWorkers(
  runtime: OrcaRuntimeService,
  bot: Bot,
  chats: BotChatRow[]
): Promise<BotChatRow[]> {
  const host = runtimeBotChatWorkerHost(runtime)
  const { build } = await readBotChatBase(host, bot)
  // Mail can be unavailable without the chat ending. Only tree placement moves work to Home.
  const byChat = new Map<string, BotChatWorker[]>(chats.map(({ id }) => [id, []]))
  const open = build.placement
    .dispatches()
    .filter(
      (dispatch) =>
        !dispatch.settled &&
        !(dispatch.workerSessionId && host.chatDeleted?.(dispatch.workerSessionId))
    )
  const placed = await placeWorkers(host, bot, [...build.chats.values()], open)
  const active = placed.filter(({ chatId }) => byChat.has(chatId))
  const ids = active.flatMap(({ dispatch }) => (dispatch.serverEnvironmentId ? [] : [dispatch.id]))
  const records = ids.length ? await host.dispatchWorkers(ids) : []
  const byId = new Map(records.map((worker) => [worker.dispatchId, worker]))
  for (const entry of active) {
    const { id: dispatchId, title } = entry.dispatch
    const record = byId.get(dispatchId)
    const state = activeBotChatWorkerState(botChatTreeDispatchWorker(entry, record))
    if (state) {
      byChat.get(entry.chatId)!.push({ dispatchId, title: record?.title ?? title ?? '', state })
    }
  }
  return chats.map((chat) => ({ ...chat, workers: byChat.get(chat.id) ?? [] }))
}

/** The bot's newest empty side chat on its agent that is still open (its tab, or none for a
 *  teammate's), so New chat opens it again; `reusable` narrows it to the chats the asker may have. */
export async function openEmptyBotChat(
  host: BotChatTreeHost & ReusableBotChatOptions,
  bot: Bot,
  reusable: (chatId: string) => boolean = () => true,
  groupId?: string
): Promise<string | null> {
  const { store, inputs, build } = await readBotChatBase(host, bot)
  const tabs = await host.chatTabs(inputs.workspaceId, groupId)
  const tabbed = new Set(tabs.map((tab) => tab.sessionId))
  const chats = orderedBaseChats(build.chats.values())
  return findReusableEmptyBotChat(chats, tabbed, store, bot, reusable, host)
}

export async function readBotChatTree(
  host: BotChatTreeHost,
  params: BotChatTreeParams
): Promise<BotChatHostTree> {
  return (await readBotChatTreeParts(host, params)).tree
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
  const { rootOf } = build
  const tabs = await host.chatTabs(inputs.workspaceId).catch(() => [])
  const handedWorkspaces =
    (params.chatId === undefined && (await host.handedWorktreeIds?.(bot).catch(() => null))) ||
    new Set<string>()
  const statusRows = host.statusRows()
  const rowByPaneKey = botStatusRowsByPaneKey(host, statusRows, handedWorkspaces)
  // A thread the bot started on its own is new until first opened anywhere (opening marks its link);
  // the same rule as the bot row's count, so the count and what its click opens agree.
  const chats = overlayBotChats(orderedBaseChats(build.chats.values()), inputs, {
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
  const everyPlaced = await placeWorkers(host, bot, chats, build.placement.dispatches())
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
    tree: folded
      ? {
          ...tree,
          chats: folded.chats,
          workspaceTasks: botWorkspaceTasks(placed, host.workspaceExists)
        }
      : tree,
    quietRunChatIds: folded?.quietRunChatIds,
    placed,
    workerChats,
    rootOf,
    unreadWorkerIds
  }
}

const sharedTreeBuilds = createSharedBotBuilds<BotChatTreeParts>()

/** A full read is shared by every caller asking at once; a page read is one caller's own. */
export function readSharedBotChatTreeParts(
  runtime: OrcaRuntimeService,
  params: BotChatTreeParams
): Promise<BotChatTreeParts> {
  const host = runtimeBotChatTreeHost(runtime)
  return params.chatId === undefined
    ? sharedTreeBuilds(runtime, params.botId, () => readBotChatTreeParts(host, params))
    : readBotChatTreeParts(host, params)
}

function runtimeBotChatWorkerHost(runtime: OrcaRuntimeService): BotChatTreeHost {
  return {
    ...runtimeBotActivityHost(runtime),
    sessionRecords: async () => {
      await runtime.parts.chatHost.ensureStructuredAgentSessionHost().catch(() => undefined)
      return readAgentSessionRecordStore()
    },
    db: () => runtime.parts.orchestration.getOrchestrationDb(),
    dispatchWorkers: async (dispatchIds) => {
      const { readDispatchWorkers } =
        await import('../../runtime/rpc/methods/orchestration/worker/session-workers-method')
      return readDispatchWorkers(runtime, dispatchIds, { lostTerminalsEnded: true })
    },
    backgroundRuns: runtime.parts.bots.lookAround,
    ...(runtime.parts.bots.botChatTreeIndex ? { index: runtime.parts.bots.botChatTreeIndex } : {}),
    homesOfChats: (bot, ids) => botHomesOfChats(runtime, bot, ids),
    chatDeleted: (sessionId) =>
      getStructuredAgentSessionHost()?.deps.store.deletedChats.hasSession(sessionId) ?? false
  }
}

export function runtimeBotChatTreeHost(
  runtime: OrcaRuntimeService
): BotChatTreeHost & ReusableBotChatOptions {
  return {
    ...runtimeBotChatWorkerHost(runtime),
    unreadForTree: () => botChatUnreadForTree(runtime.parts.events),
    workerCache: runtime.parts.bots.botChatTreeWorkers,
    pairedServerCards: (botId) =>
      hasPairedServerCards(runtime.parts.orchestration.getOrchestrationDb(), botId),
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
