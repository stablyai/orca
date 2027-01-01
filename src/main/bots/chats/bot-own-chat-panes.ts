// `bots.chats.own`: each bot's own side chats as its row's line reads them, and every piece of its work
// that is someone else's, so each status surface counts only its reader's own. One read for every bot
// on the host (or the bots a notice named); its database reads are batched across all of them.
import type { BotRowLineChat } from '#shared/bots/sidebar/bot-row-line'
import type { BotOthersWork, BotOthersWorkspace } from '#shared/bots/sharing/bot-others-work'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import { sameBotHome, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import { folderWorkspaceKey, workspaceKeyOfRow } from '#shared/workspace/identity/workspace-scope'
import type { Bot } from '#shared/bot-types'
import {
  buildBotChatBase,
  readBotChatInputs,
  type BotChatBaseBuild,
  type BotChatInputs
} from '../chat-tree/bot-chat-tree-base'
import type { BotChatTreeHost } from '../chat-tree/bot-chat-tree-host'
import { isBotOwnChat } from './bot-own-chat'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { readSessionParties } from '../../runtime/orchestration/addressing/session-party-reader'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { BotConversationActsForSources } from '../access/bot-conversation-acts-for'
import type { AgentWorkerWorkspace } from '../../runtime/workspaces/process-listing/agent-workspace-set'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { isWorkOf, readWorkPeople, type WorkPerson } from '../team-share/work-person'

/** Who reads, and what tells whose each piece of work is. Without it every chat is the reader's. */
type BotOwnWorkReader = {
  reader: BotHomeOf
  sources: BotConversationActsForSources & {
    parts: { catalog: Pick<WorkspaceLookupsPart, 'readAgentWorkerWorkspaces'> }
  }
  signal?: AbortSignal
}

type BotOwnWork = {
  /** Agent id to its reader's own open side chats, the reader's Home and threads left out (the line
   *  names those its own way). */
  chats: Record<string, BotRowLineChat[]>
  /** Agent id to its work that is someone else's; an agent with none is absent. */
  othersWork: Record<string, BotOthersWork>
}

type Built = { bot: Bot; inputs: BotChatInputs; build: BotChatBaseBuild }

/** How long this read may hold the host's thread before other work gets a turn. */
const TURN_MS = 12

// One catalog projection and one run-history scan for the requested bots in this synchronous pass.
function ownWorkInputHost(
  host: BotChatTreeHost,
  bots: readonly Bot[]
): Parameters<typeof readBotChatInputs>[0] {
  if (bots.length < 2) {
    return host
  }
  const homes = new Set<string>(bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId)))
  const automations = host
    .automations()
    .filter((row) => row.workspaceId && homes.has(row.workspaceId))
  try {
    const runs = host.automationRuns(automations.map((row) => row.id))
    return {
      externalConversations: (id) => host.externalConversations(id),
      automations: () => automations,
      automationRuns: () => runs
    }
  } catch {
    // Retry per bot so one unreadable history cannot hide another bot's runs.
    return host
  }
}

/** Throws while the session records can't be read: which chats are whose is not known then. */
export async function readBotOwnWork(
  host: BotChatTreeHost,
  botIds?: readonly string[],
  ownership?: BotOwnWorkReader
): Promise<BotOwnWork> {
  const named = botIds ? new Set(botIds) : null
  const startTurn = async () => {
    const store = await host.sessionRecords()
    ownership?.signal?.throwIfAborted()
    if (!store) {
      throw new Error('runtime_unavailable')
    }
    const bots = host.bots().filter((bot) => !named || named.has(bot.id))
    const byId = new Map(bots.map((bot) => [bot.id, bot]))
    return { since: performance.now(), store, byId, inputHost: ownWorkInputHost(host, bots) }
  }
  let turn = await startTurn()
  const built: Built[] = []
  for (const id of turn.byId.keys()) {
    if (performance.now() - turn.since >= TURN_MS) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      // Agents, their shares and the stores can change or go while other work runs.
      turn = await startTurn()
    }
    const { store, inputHost } = turn
    const bot = turn.byId.get(id)
    if (!bot) {
      continue
    }
    const inputs = readBotChatInputs(inputHost, bot)
    const build = host.index
      ? host.index.base(bot, inputs)
      : buildBotChatBase(
          { db: host.db(), backgroundRuns: host.backgroundRuns },
          store,
          inputs,
          store.listRecords()
        )
    built.push({ bot, inputs, build })
  }
  if (built.length === 0) {
    return { chats: {}, othersWork: {} }
  }
  const workers = ownership
    ? await ownership.sources.parts.catalog.readAgentWorkerWorkspaces(built.map((b) => b.bot.id))
    : new Map<string, AgentWorkerWorkspace[]>()
  ownership?.signal?.throwIfAborted()
  // Every agent's open chats, live Dispatches and worker workspaces, classed in one batch (`readWorkPeople`).
  const people = ownership
    ? readWorkPeople(ownership.sources, {
        chats: built.flatMap(({ build, inputs }) => {
          // A live Dispatch or an automation can be under a closed chat, whose Home it still is.
          const under = new Set([
            ...Array.from(build.placement.liveDispatches(), (dispatch) => dispatch.chatId),
            ...Array.from(inputs.automationById.values(), ({ bot }) => bot?.chat?.sessionId)
          ])
          return [
            ...build.openChats.values(),
            ...[...under].flatMap((id) => (id ? [build.chats.get(id) ?? { chatId: id }] : []))
          ]
        }),
        dispatchIds: built.flatMap(({ build }) =>
          Array.from(build.placement.liveDispatches(), (dispatch) => dispatch.id)
        ),
        taskIds: [...new Set([...workers.values()].flat().flatMap((worker) => worker.taskId ?? []))]
      })
    : null
  const ownsChat = (chat: { chatId: string }): boolean =>
    !ownership || isWorkOf(people?.chats.get(chat.chatId) ?? 'owner', ownership.reader)
  // Before the tab reads below wait, so it describes the same work `people` classed.
  const othersWork =
    ownership && people ? readOthersWork(built, workers, people, ownership.reader) : {}
  const chats = await ownSideChats(host, turn.store, built, ownsChat, ownership)
  return { chats, othersWork }
}

async function ownSideChats(
  host: BotChatTreeHost,
  store: NonNullable<Awaited<ReturnType<BotChatTreeHost['sessionRecords']>>>,
  built: readonly Built[],
  ownsChat: (chat: { chatId: string; whoseHome?: BotHomeOf }) => boolean,
  { reader, signal }: Pick<BotOwnWorkReader, 'reader' | 'signal'> = { reader: 'owner' }
): Promise<Record<string, BotRowLineChat[]>> {
  const chats: Record<string, BotRowLineChat[]> = {}
  const sides = built.flatMap((entry) => {
    const { inputs, build } = entry
    const threads = new Set(inputs.links.map((link) => build.rootOf(link.sessionId)))
    return [...build.openChats.values()].flatMap((chat) => {
      // A room seat stays the bot's own even after an automation ran there.
      const own =
        (chat.origin === 'side' || isBotGroupMemberSession(chat.chatId)) &&
        !chat.worker &&
        !(chat.whoseHome && sameBotHome(chat.whoseHome, reader)) &&
        !threads.has(chat.chatId) &&
        ownsChat(chat)
      const record = own && store.getRecord(build.sessionOfChat.get(chat.chatId) ?? chat.chatId)
      return record ? [{ entry, chat, record }] : []
    })
  })
  if (sides.length === 0) {
    return chats
  }
  // One party read for every bot's side chats, not two lookups for each.
  const root = createCanonicalOrcaSessionResolver(store)
  const parties = readSessionParties(
    host.db(),
    sides.flatMap(({ record }) =>
      isOrcaSessionId(record.sessionId) ? [root(record.sessionId)] : []
    )
  )
  // The chats tree lists a Dispatch worker in the home as a side chat; the line counts it as a worker.
  const own = sides.filter(({ record }) => isBotOwnChat(record, parties, store))
  for (const [{ bot, inputs, build }, listed] of Map.groupBy(own, ({ entry }) => entry)) {
    const tabs = await host.chatTabs(inputs.workspaceId).catch(() => [])
    signal?.throwIfAborted()
    const tabTitles = new Map(
      tabs.flatMap((tab) => (tab.title ? [[build.rootOf(tab.sessionId), tab.title] as const] : []))
    )
    chats[bot.id] = listed.map(({ chat }) => ({
      paneKey: chat.paneKey,
      title: tabTitles.get(chat.chatId) || chat.title
    }))
  }
  return chats
}

/** Every agent's work that is not the reader's (`isWorkOf`): its open chats, its live Dispatches
 *  (their worker chats' panes too), the worker workspaces only others work in, and automations homed
 *  with others. A live Dispatch is its Run's, else (a paired server's own, with no row here) its
 *  chat's; a workspace with no live Dispatch is the Run that made it; work with no stamp is the owner's. */
function readOthersWork(
  built: readonly Built[],
  workers: ReadonlyMap<string, readonly AgentWorkerWorkspace[]>,
  people: ReturnType<typeof readWorkPeople>,
  reader: BotHomeOf
): Record<string, BotOthersWork> {
  const theirs = (person: WorkPerson | undefined) => !isWorkOf(person ?? 'owner', reader)
  const byBot: Record<string, BotOthersWork> = {}
  for (const { bot, inputs, build } of built) {
    const others: BotOthersWork = {
      chatIds: [],
      paneKeys: [],
      dispatchIds: [],
      workspaces: [],
      automationIds: []
    }
    for (const chat of build.openChats.values()) {
      if (theirs(people.chats.get(chat.chatId))) {
        others.chatIds.push(chat.chatId)
        others.paneKeys.push(chat.paneKey)
      }
    }
    // A workspace a live Dispatch of the reader's works in is theirs, whoever else works there too.
    const ownLive = new Set<string>()
    const othersLive = new Map<string, BotOthersWorkspace>()
    for (const dispatch of build.placement.liveDispatches()) {
      const person =
        people.dispatches.get(dispatch.id) ??
        (dispatch.chatId ? people.chats.get(dispatch.chatId) : undefined)
      const workspace: BotOthersWorkspace | null = dispatch.worktreeId
        ? {
            key: workspaceKeyOfRow(dispatch.worktreeId),
            ...(dispatch.serverEnvironmentId ? { environmentId: dispatch.serverEnvironmentId } : {})
          }
        : null
      const id = workspace ? othersWorkspaceId(workspace) : null
      if (!theirs(person)) {
        if (id) {
          ownLive.add(id)
        }
        continue
      }
      others.dispatchIds.push(dispatch.id)
      if (dispatch.workerSessionId) {
        others.paneKeys.push(chatPaneKey(dispatch.workerSessionId))
      } else if (dispatch.workerPaneKey) {
        others.paneKeys.push(dispatch.workerPaneKey)
      }
      if (workspace && id) {
        othersLive.set(id, workspace)
      }
    }
    for (const [id, workspace] of othersLive) {
      if (!ownLive.has(id)) {
        others.workspaces.push(workspace)
      }
    }
    for (const worker of workers.get(bot.id) ?? []) {
      const id = othersWorkspaceId({ key: worker.key })
      if (ownLive.has(id) || othersLive.has(id)) {
        continue
      }
      if (theirs(worker.taskId ? people.tasks.get(worker.taskId) : undefined)) {
        others.workspaces.push({ key: worker.key })
      }
    }
    for (const automation of inputs.automationById.values()) {
      const target = automation.bot
      const person: WorkPerson = target?.home
        ? { accountId: target.home }
        : target?.chat
          ? (people.chats.get(target.chat.sessionId) ?? 'owner')
          : 'owner'
      if (theirs(person)) {
        others.automationIds.push(automation.id)
      }
    }
    if (Object.values(others).some((list) => list.length > 0)) {
      byBot[bot.id] = others
    }
  }
  return byBot
}

function othersWorkspaceId(workspace: BotOthersWorkspace): string {
  return `${workspace.environmentId ?? ''}\n${workspace.key}`
}
