// `bots.chats.own`: each bot's own side chats as its row's line reads them, and every piece of its work
// that is someone else's, so each status surface counts only its reader's own. One read for every bot
// on the host (or the bots a notice named); its database reads are batched across all of them.
import type { BotRowLineChat } from '#shared/bots/sidebar/bot-row-line'
import type { BotOthersWork, BotOthersWorkspace } from '#shared/bots/sharing/bot-others-work'
import { structuredAgentSessionIdOfTab } from '#shared/agent-session/view/structured-agent-session-tab'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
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
import type { BotChatTreeDispatch } from '#shared/bots/chat-tree/bot-chat-tree-model'
import { isBotOwnChat } from './bot-own-chat'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { readSessionParties } from '../../runtime/orchestration/addressing/session-party-reader'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { BotConversationActsForSources } from '../access/bot-conversation-acts-for'
import type { AgentWorkerWorkspace } from '../../runtime/workspaces/process-listing/agent-workspace-set'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { isWorkOf, readWorkPeople, type WorkPerson } from '../team-share/work-person'
import { chatsSharedWith } from '../team-share/bot-chat-shares'

/** Who reads, and what tells whose each piece of work is; a chat shared with the reader is theirs too.
 *  Without it every chat is the reader's. */
type BotOwnWorkReader = {
  reader: BotHomeOf
  sources: BotConversationActsForSources & {
    parts: { catalog: Pick<WorkspaceLookupsPart, 'readAgentWorkerWorkspaces'> }
  }
}

type BotOwnWork = {
  /** Agent id to its reader's own open side chats, the reader's Home and threads left out (the line
   *  names those its own way). */
  chats: Record<string, BotRowLineChat[]>
  /** Agent id to its work that is someone else's; an agent with none is absent. */
  othersWork: Record<string, BotOthersWork>
}

type Built = { bot: Bot; inputs: BotChatInputs; build: BotChatBaseBuild }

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
  const store = await host.sessionRecords()
  if (!store) {
    throw new Error('runtime_unavailable')
  }
  const db = host.db()
  const named = botIds ? new Set(botIds) : null
  const bots = host.bots().filter((bot) => !named || named.has(bot.id))
  if (bots.length === 0) {
    return { chats: {}, othersWork: {} }
  }
  const inputHost = ownWorkInputHost(host, bots)
  const built: Built[] = bots.map((bot) => {
    const inputs = readBotChatInputs(inputHost, bot)
    const build = host.index
      ? host.index.base(bot, inputs)
      : buildBotChatBase(
          { db, backgroundRuns: host.backgroundRuns },
          store,
          inputs,
          store.listRecords()
        )
    return { bot, inputs, build }
  })
  // Every agent's chats, live Dispatches and worker workspaces, classed in one batch (`readWorkPeople`).
  const live = built.flatMap(({ bot, build }) =>
    build.placement
      .dispatches()
      .filter((dispatch) => !dispatch.settled)
      .map((dispatch) => ({ bot, dispatch }))
  )
  const shared: ReadonlySet<string> = ownership
    ? chatsSharedWith(
        ownership.sources,
        built.flatMap(({ build }) => [...build.chats.keys()]),
        ownership.reader
      )
    : new Set()
  // The reader opens these workers' chats with the shared chat, settled ones too.
  const sharedWork = shared.size
    ? built.flatMap(({ build }) =>
        build.placement
          .dispatches()
          .filter((dispatch) => shared.has(dispatch.chatId ?? '') && workerSessionOf(dispatch))
      )
    : []
  const workers = ownership
    ? await ownership.sources.parts.catalog.readAgentWorkerWorkspaces(bots.map((bot) => bot.id))
    : new Map<string, AgentWorkerWorkspace[]>()
  const people = ownership
    ? readWorkPeople(ownership.sources, {
        chats: built.flatMap(({ build, inputs }) => [
          ...build.chats.values(),
          ...[...inputs.automationById.values()].flatMap((automation) =>
            automation.bot?.chat ? [{ chatId: automation.bot.chat.sessionId }] : []
          )
        ]),
        dispatchIds: [
          ...new Set([
            ...live.map(({ dispatch }) => dispatch.id),
            ...sharedWork.map(({ id }) => id)
          ])
        ],
        taskIds: [...new Set([...workers.values()].flat().flatMap((worker) => worker.taskId ?? []))]
      })
    : null
  const ownsChat = (chat: { chatId: string }): boolean =>
    !ownership ||
    shared.has(chat.chatId) ||
    isWorkOf(people?.chats.get(chat.chatId) ?? 'owner', ownership.reader)
  const chats: Record<string, BotRowLineChat[]> = {}
  for (const { bot, inputs, build } of built) {
    const own = store
      ? await ownSideChats(host, store, db, inputs, build, ownership?.reader ?? 'owner', ownsChat)
      : []
    if (own.length > 0) {
      chats[bot.id] = own
    }
  }
  const othersWork =
    ownership && people
      ? readOthersWork(bots, built, live, workers, people, ownsChat, shared, ownership.reader)
      : {}
  return { chats, othersWork }
}

async function ownSideChats(
  host: BotChatTreeHost,
  store: NonNullable<Awaited<ReturnType<BotChatTreeHost['sessionRecords']>>>,
  db: ReturnType<BotChatTreeHost['db']>,
  inputs: BotChatInputs,
  build: BotChatBaseBuild,
  reader: BotHomeOf,
  ownsChat: (chat: { chatId: string; whoseHome?: BotHomeOf }) => boolean
): Promise<BotRowLineChat[]> {
  const threads = new Set(inputs.links.map((link) => build.rootOf(link.sessionId)))
  const sides = [...build.chats.values()].flatMap((chat) => {
    const record = store.getRecord(build.sessionOfChat.get(chat.chatId) ?? chat.chatId)
    // A room seat stays the bot's own even after an automation ran there.
    return (chat.origin === 'side' || isBotGroupMemberSession(chat.chatId)) &&
      !(chat.whoseHome && sameBotHome(chat.whoseHome, reader)) &&
      !chat.closed &&
      !threads.has(chat.chatId) &&
      ownsChat(chat) &&
      record
      ? [{ chat, record }]
      : []
  })
  if (sides.length === 0) {
    return []
  }
  // One party read for the bot's side chats, not two lookups for each.
  const root = createCanonicalOrcaSessionResolver(store)
  const parties = readSessionParties(
    db,
    sides.flatMap(({ record }) =>
      isOrcaSessionId(record.sessionId) ? [root(record.sessionId)] : []
    )
  )
  // The chats tree lists a Dispatch worker in the home as a side chat; the line counts it as a worker.
  const own = sides.flatMap(({ chat, record }) =>
    isBotOwnChat(record, parties, store) ? [chat] : []
  )
  if (own.length === 0) {
    return []
  }
  const tabs = await host.chatTabs(inputs.workspaceId).catch(() => [])
  const tabTitles = new Map(
    tabs.flatMap((tab) => (tab.title ? [[build.rootOf(tab.sessionId), tab.title] as const] : []))
  )
  return own.map((chat) => ({
    paneKey: chat.paneKey,
    title: tabTitles.get(chat.chatId) || chat.title
  }))
}

/** An older Dispatch names its worker by pane alone. */
const workerSessionOf = ({ workerSessionId, workerPaneKey }: BotChatTreeDispatch) =>
  workerSessionId ?? structuredAgentSessionIdOfTab(parsePaneKey(workerPaneKey ?? '')?.tabId ?? '')

/** The sessions a reader opens only because a chat was shared with them: that chat, closed or not, and its
 *  workers' but those they started. A chat a /clear moved on goes by its live session too. */
function sharedNotTheirs(
  { chats, placement, rootOf }: BotChatBaseBuild,
  shared: ReadonlySet<string>,
  people: ReturnType<typeof readWorkPeople>,
  theirs: (person: WorkPerson | undefined) => boolean
): string[] {
  if (shared.size === 0) {
    return []
  }
  const personOf = new Map<string, WorkPerson | undefined>()
  for (const id of chats.keys()) {
    if (shared.has(id)) {
      personOf.set(id, people.chats.get(id))
    }
  }
  const work = placement
    .dispatches()
    .toSorted((a, b) => (a.startedAt ?? a.at) - (b.startedAt ?? b.at))
  // A worker used again is its last Run's.
  for (const dispatch of work) {
    const { id, chatId } = dispatch
    const session = workerSessionOf(dispatch)
    if (session && chatId && shared.has(chatId)) {
      personOf.set(session, people.dispatches.get(id) ?? people.chats.get(chatId))
    }
  }
  return [...personOf].flatMap(([id, person]) => {
    const live = chats.get(rootOf(id))?.liveSessionId
    return theirs(person) ? [id, ...(live && live !== id ? [live] : [])] : []
  })
}

/** Every agent's work that is not the reader's (`isWorkOf`): its open chats, its live Dispatches
 *  (their worker chats' panes too), the worker workspaces only others work in, and automations homed
 *  with others. A live Dispatch is its Run's, else (a paired server's own, with no row here) its
 *  chat's; a workspace with no live Dispatch is the Run that made it; work with no stamp is the owner's. */
function readOthersWork(
  bots: readonly Bot[],
  built: readonly Built[],
  live: readonly { bot: Bot; dispatch: BotChatTreeDispatch }[],
  workers: ReadonlyMap<string, readonly AgentWorkerWorkspace[]>,
  people: ReturnType<typeof readWorkPeople>,
  ownsChat: (chat: { chatId: string }) => boolean,
  shared: ReadonlySet<string>,
  reader: BotHomeOf
): Record<string, BotOthersWork> {
  const theirs = (person: WorkPerson | undefined) => !isWorkOf(person ?? 'owner', reader)
  const byBot: Record<string, BotOthersWork> = {}
  for (const bot of bots) {
    const entry = built.find((candidate) => candidate.bot === bot)
    const others: BotOthersWork = {
      chatIds: [],
      paneKeys: [],
      dispatchIds: [],
      workspaces: [],
      automationIds: []
    }
    for (const chat of entry?.build.chats.values() ?? []) {
      if (!chat.closed && !ownsChat(chat)) {
        others.chatIds.push(chat.chatId)
        others.paneKeys.push(chat.paneKey)
      }
    }
    const sharedIds = entry ? sharedNotTheirs(entry.build, shared, people, theirs) : []
    if (sharedIds.length > 0) {
      others.sharedChatIds = sharedIds
    }
    // A workspace a live Dispatch of the reader's works in is theirs, whoever else works there too.
    const ownLive = new Set<string>()
    const othersLive = new Map<string, BotOthersWorkspace>()
    for (const { dispatch } of live.filter((entry) => entry.bot === bot)) {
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
    for (const automation of entry?.inputs.automationById.values() ?? []) {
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
