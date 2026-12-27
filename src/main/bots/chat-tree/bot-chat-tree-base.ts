// What a bot's chats tree is built from on its host, apart from live status, tabs and read state: the
// chats its records name and the Dispatches they started. The index keeps one per bot between reads;
// a full build from every record is the same function, and the index's oracle.
import { teammateHomeTitlesBySession } from '../../runtime/agent-session/records/agent-session-record-home-names'
import { botChatPreviewText } from '../../../shared/bots/chats/bot-chat-preview-text'
import type { AgentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { defaultAgentChatLabel } from '../../../shared/agent-session/conversation-naming/agent-session-chat-label'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import { botOfHomeWorkspace } from '../../../shared/bots/workspaces/bot-homes'
import type { BotChatTreeChat } from '../../../shared/bots/chat-tree/bot-chat-tree'
import { HOME_CHAT_TITLE } from '../../../shared/bots/chat-tree/bot-chat-tree-model'
import {
  BOT_HOME_NAME,
  botHomeRoots,
  botHomes,
  type BotHomeOf
} from '../../../shared/bots/chats/bot-home-of'
import {
  CONNECTOR_SOURCE_NAMES,
  type ExternalConversationLink
} from '../../../shared/connectors/external-conversation-link'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader,
  type LineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  localSessionParty,
  structuredSessionMailReachWith
} from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  readSessionParties,
  type SessionPartyReader
} from '../../runtime/orchestration/addressing/session-party-reader'
import {
  botChatRecordEmpty,
  botChatRecordRow
} from '../../runtime/rpc/methods/bots/chats/chat-list'
import { automationRuns, type BotActivityHost } from '../work/bot-activity-host'
import { isBotBackgroundRun } from '../automations/bot-background-run-records'
import type { BotBackgroundRuns } from '../automations/bot-background-run-records'
import { BotDispatchPlacement } from '../work/bot-chat-dispatches'
import { chatPaneKey } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { terminalRunChatId } from './bot-chat-tree-rows'
import {
  setBotBaseChat,
  automationChatOrigin,
  automationOriginsWithoutRuns,
  recordedAutomationChatOrigins,
  type BotChatOriginOf
} from '../automations/bot-chat-automation-origin'

// As the chat tabs name an unnamed chat; a host string, like the tab titles it stands beside.
const NEW_CHAT_TITLE = 'New chat'

/** What, besides its records, a bot's chats come from: its links, automations and their runs. */
export type BotChatInputs = {
  bot: Bot
  workspaceId: string
  links: readonly ExternalConversationLink[]
  automationById: ReadonlyMap<string, Automation>
  runs: readonly AutomationRun[]
}

export function readBotChatInputs(
  host: Pick<BotActivityHost, 'externalConversations' | 'automations' | 'automationRuns'>,
  bot: Bot
): BotChatInputs {
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const automations = host
    .automations()
    .filter((automation) => automation.workspaceId === workspaceId)
  return {
    bot,
    workspaceId,
    links: host.externalConversations(bot.folderWorkspaceId),
    automationById: new Map(automations.map((automation) => [automation.id, automation])),
    runs: automationRuns(host, automations)
  }
}

/** Everything in the inputs a base depends on: which sessions and panes are the bot's, and how each
 *  chat's origin names it. Live run state and seen marks are read fresh on every read. */
export function botChatInputsKey(inputs: BotChatInputs): string {
  const { bot } = inputs
  // Runs without a chat session or terminal pane never enter chats, originBySessionId, or placement.
  const activeRuns = inputs.runs.filter((run) => Boolean(run.chatSessionId || run.terminalPaneKey))
  return JSON.stringify([
    bot.folderWorkspaceId,
    botHomes(bot).map((home) => home.sessionId),
    // Teammate Homes are titled at read time; a title change must rebuild what was built from it.
    [...teammateHomeTitlesBySession(bot)],
    [...automationOriginsWithoutRuns(inputs.automationById)],
    activeRuns.map((run) => [
      run.id,
      run.automationId,
      run.chatSessionId ?? null,
      run.terminalPaneKey ?? null,
      inputs.automationById.get(run.automationId)?.name ?? null
    ]),
    inputs.links.map((l) => [l.sessionId, l.source, l.place ?? null, l.title ?? null])
  ])
}

/** A chat as its records say it, before live status, tabs and read state. */
// `liveSessionId`: the lineage's live session, when a /clear moved the chat past its own.
export type BotChatBaseChat = Pick<
  BotChatTreeChat,
  'chatId' | 'origin' | 'originLabel' | 'lastActiveAt' | 'preview' | 'liveSessionId' | 'closed'
> & {
  /** The owner's Home Chat: owner-only work (extras, handed workspaces) binds to it alone. */
  home: boolean
  /** Whose Home Chat it is, the owner's or a teammate's; absent for any other chat. Host-internal:
   *  each viewer's projection decides how it shows. */
  whoseHome?: BotHomeOf
  /** Its own name, else its origin's, else the provider's default; a tab's title wins over it. */
  title: string
  /** The pane whose status is this chat's: its lineage's live session. */
  paneKey: string
  /** A side chat nobody has written in yet; it lists only while its tab is open. */
  empty: boolean
  worker?: boolean
}

export type BotChatBaseContext = { db: OrchestrationDb; backgroundRuns: BotBackgroundRuns }

/** A built base, with what it takes to change one chat or one Dispatch in place. */
export type BotChatBaseBuild = {
  inputsKey: string
  chats: Map<string, BotChatBaseChat>
  openRecordedChats: Map<string, BotChatBaseChat>
  /** The session ids the chats were read from, each the latest of its lineage. */
  sessionOfChat: Map<string, string>
  /** Chat pane key to session id, shared with placement's `chatOfPaneKey` lookup. */
  sessionByPaneKey: Map<string, string>
  placement: BotDispatchPlacement
  rootOf: (sessionId: string) => string
  homeRoots: ReadonlyMap<string, BotHomeOf>
  originBySessionId: ReadonlyMap<string, BotChatOriginOf>
  /** How a chat no saved run names is named by its recorded automation. */
  originByAutomationId: ReadonlyMap<string, BotChatOriginOf>
}

type BotChatRecordRow = NonNullable<ReturnType<typeof botChatRecordRow>>
type BotChatBasePartial = Pick<
  BotChatBaseBuild,
  'rootOf' | 'homeRoots' | 'originBySessionId' | 'originByAutomationId'
>

/** The row a record lists as, or null for none of the bot's (another home, cleared into a successor, a
 *  background run). */
function botChatBaseRow(
  ctx: BotChatBaseContext,
  bot: Pick<Bot, 'folderWorkspaceId'>,
  record: AgentSessionConversationView,
  build: BotChatBasePartial
): BotChatRecordRow | null {
  return botOfHomeWorkspace([bot], record.location.workspaceId) &&
    !isBotBackgroundRun(ctx.backgroundRuns, record)
    ? botChatRecordRow(record, build.rootOf, build.homeRoots)
    : null
}

/** Workers belong under their parent dispatch. Other non-chat records can still start dispatches. */
export function botChatBaseChat(
  ctx: BotChatBaseContext,
  store: AgentSessionRecordReader,
  bot: Pick<Bot, 'folderWorkspaceId'>,
  record: AgentSessionConversationView,
  build: BotChatBasePartial,
  origins?: ReadonlyMap<string, BotChatOriginOf>
): BotChatBaseChat | null {
  const row = botChatBaseRow(ctx, bot, record, build)
  if (!row) {
    return null
  }
  const running = resolveLineageRunningSession(store, row.id)
  const recorded = origins ?? recordedAutomationChatOrigins(ctx.db, build, [row.id])
  return botChatBaseChatOfRow(ctx.db, store, record, row, running, build, recorded)
}

function botChatBaseChatOfRow(
  parties: SessionPartyReader,
  store: AgentSessionRecordReader,
  record: AgentSessionConversationView,
  row: BotChatRecordRow,
  /** The chat's lineage walked once, for its live session and its end. */
  running: LineageRunningSession,
  build: BotChatBasePartial,
  recorded: ReadonlyMap<string, BotChatOriginOf>
): BotChatBaseChat {
  const party = localSessionParty(running, parties, store)
  const worker = party !== undefined && party?.terminalHandle !== null
  const live = running.kind === 'unverifiable' ? null : running.record
  // Only a chat that truly ended is closed: one on another host or behind an unverifiable /clear is not.
  const root = store.getRecord(row.id)
  const reach = {
    running: () => running,
    addressable: () => Boolean(party)
  }
  const closed = root ? structuredSessionMailReachWith(reach, store, root).kind === 'ended' : false
  // Only the owner's Home is the Home row here; a teammate's lists by its own name until a viewer's
  // projection makes it theirs.
  const ownerHome = row.homeOf === 'owner'
  const origin = ownerHome
    ? { origin: 'home' as const }
    : (build.originBySessionId.get(row.id) ?? recorded.get(row.id))
  const preview = botChatPreviewText(row.lastSaid ?? row.lastAsked ?? '')
  return {
    chatId: row.id,
    home: ownerHome,
    ...(worker ? { worker } : {}),
    ...(row.homeOf ? { whoseHome: row.homeOf } : {}),
    title: ownerHome
      ? row.title && row.title !== BOT_HOME_NAME
        ? row.title
        : HOME_CHAT_TITLE
      : row.title ||
        origin?.title ||
        // An unnamed chat keeps the name its tab gave it once the tab closes.
        (root ? defaultAgentChatLabel(root.provider) : NEW_CHAT_TITLE),
    origin: origin?.origin ?? 'side',
    ...(origin && 'label' in origin && origin.label ? { originLabel: origin.label } : {}),
    lastActiveAt: row.lastActivityAt,
    ...(preview ? { preview } : {}),
    paneKey: chatPaneKey(live?.sessionId ?? row.id),
    ...(live && live.sessionId !== row.id ? { liveSessionId: live.sessionId } : {}),
    closed,
    empty:
      !worker && !origin && !row.homeOf && record.sessionId === row.id && botChatRecordEmpty(record)
  }
}

/** Builds a bot's base from the records in its home; the full build passes every record. */
export function buildBotChatBase(
  ctx: BotChatBaseContext,
  store: AgentSessionRecordReader | null,
  inputs: BotChatInputs,
  records: readonly AgentSessionConversationView[]
): BotChatBaseBuild {
  const root = store ? createCanonicalOrcaSessionResolver(store) : (id: string) => id
  const rootOf = (id: string): string => (isOrcaSessionId(id) ? root(id) : id)
  const homeRoots = botHomeRoots(inputs.bot, rootOf)
  const originByAutomationId = automationOriginsWithoutRuns(inputs.automationById)
  const originBySessionId = new Map<string, BotChatOriginOf>()
  const terminalChats = new Set<string>()
  for (const run of inputs.runs) {
    const automation = inputs.automationById.get(run.automationId)
    if (run.chatSessionId && automation) {
      originBySessionId.set(rootOf(run.chatSessionId), automationChatOrigin(automation))
    } else if (automation) {
      terminalChats.add(terminalRunChatId(run.id))
    }
  }
  for (const link of inputs.links) {
    originBySessionId.set(rootOf(link.sessionId), {
      origin: Object.hasOwn(CONNECTOR_SOURCE_NAMES, link.source) ? link.source : 'side',
      ...(link.place ? { label: link.place } : {}),
      ...(link.title ? { title: link.title } : {})
    })
  }
  const homeRecords = records.filter((record) =>
    botOfHomeWorkspace([inputs.bot], record.location.workspaceId)
  )
  const chats = new Map<string, BotChatBaseChat>()
  const openRecordedChats = new Map<string, BotChatBaseChat>()
  const sessionOfChat = new Map<string, string>()
  const partial = { rootOf, homeRoots, originBySessionId, originByAutomationId }
  if (store) {
    const rows = homeRecords.flatMap((record) => {
      const row = botChatBaseRow(ctx, inputs.bot, record, partial)
      return row ? [{ record, row, running: resolveLineageRunningSession(store, row.id) }] : []
    })
    // One party read for the chats whose end the base checks; another host's chat, or a lineage that
    // can't be verified, is judged without this host's rows.
    const parties = readSessionParties(
      ctx.db,
      rows.flatMap(({ row, running }) =>
        running.kind === 'here' && isOrcaSessionId(running.sessionId) ? [row.id] : []
      )
    )
    const chatIds = rows.map(({ row }) => row.id)
    const recorded = recordedAutomationChatOrigins(ctx.db, partial, chatIds)
    for (const { record, row, running } of rows) {
      const chat = botChatBaseChatOfRow(parties, store, record, row, running, partial, recorded)
      setBotBaseChat({ chats, openRecordedChats, originBySessionId }, chat)
      sessionOfChat.set(chat.chatId, record.sessionId)
    }
  }
  const chatOfSession = (sessionId: string): string | null => {
    const id = rootOf(sessionId)
    const chat = chats.get(id)
    return (chat && !chat.worker) || terminalChats.has(id) ? id : null
  }
  const sessionIds = [
    ...new Set([
      ...homeRecords.map((record) => record.sessionId),
      ...inputs.runs.flatMap((run) => (run.chatSessionId ? [run.chatSessionId] : [])),
      ...inputs.links.map((link) => link.sessionId)
    ])
  ]
  // Walk a worker only through its parent dispatch so nested work retains the originating chat.
  const creators = sessionIds.filter((id) => !chats.get(rootOf(id))?.worker)
  const sessionByPaneKey = new Map(creators.map((sessionId) => [chatPaneKey(sessionId), sessionId]))
  // A terminal run's workers go under its own row.
  const runByPaneKey = new Map(
    inputs.runs.flatMap((run) =>
      run.terminalPaneKey && !run.chatSessionId
        ? [[run.terminalPaneKey, terminalRunChatId(run.id)] as const]
        : []
    )
  )
  const chatOfPaneKey = (paneKey: string): string | null => {
    const sessionId = sessionByPaneKey.get(paneKey)
    const runChat = runByPaneKey.get(paneKey)
    if (sessionId) {
      return chatOfSession(sessionId)
    }
    return runChat && terminalChats.has(runChat) ? runChat : null
  }
  const placement = new BotDispatchPlacement(chatOfSession, chatOfPaneKey, {
    orcaSessionIds: creators,
    paneKeys: [
      ...sessionByPaneKey.keys(),
      ...inputs.runs.flatMap((run) => (run.terminalPaneKey ? [run.terminalPaneKey] : []))
    ]
  }).walk(ctx.db)
  return {
    inputsKey: botChatInputsKey(inputs),
    chats,
    openRecordedChats,
    sessionOfChat,
    sessionByPaneKey,
    placement,
    ...partial
  }
}

/** Newest first; the id breaks ties, so a full build and the index list chats alike. */
export function orderedBaseChats(chats: Iterable<BotChatBaseChat>): BotChatBaseChat[] {
  return [...chats].sort(
    (a, b) =>
      b.lastActiveAt - a.lastActiveAt || (a.chatId < b.chatId ? -1 : a.chatId > b.chatId ? 1 : 0)
  )
}

/** A base as the oracle compares it: chats and Dispatches in one order, whatever order they were found. */
export function comparableBotChatBase(build: BotChatBaseBuild): string {
  return JSON.stringify({
    chats: orderedBaseChats(build.chats.values()),
    dispatches: build.placement.dispatches().toSorted((a, b) => (a.id < b.id ? -1 : 1))
  })
}
