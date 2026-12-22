import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
// `bots.chats`: a bot's chats that mail can reach, newest first, so a bot can pick one by title and
// last ask and send it `--chat <id>`.
import type { Bot } from '../../../../shared/bot-types'
import type { BotChatRow } from '../../../../shared/bots/bot-chat-row'
import { botHomeRoots, type BotHomeOf } from '../../../../shared/bots/bot-home-of'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { BotRosterEntry } from '../../../../shared/bot-roster'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../../shared/shell/launch/shell-argument-quoting'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { BotChatOpen, BotChats, BotChatsSeen } from '../../../../shared/rpc-contract/bots-params'
import { BotChatCloseParams } from '../../../../shared/rpc-contract/agent-chat-close-params'
import { closeFinishedBotChat } from '../../agent-conversations/agent-chat-close'
import { BOT_CHAT_ID_PREFIX } from '../../../../shared/bots/bot-chat-row'
import { showBotSessionTab } from '../../../bots/bot-session-tab-show'
import { agentLaunchMovesHostWindow } from './agent-launch/agent-launch-tab-publication'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { LOOK_AROUND_REFUSAL } from '../../../bots/bot-look-around-policy'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '../../../../shared/agent-session/identity/orca-session-address'
import { createCanonicalOrcaSessionResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import {
  clearedInto,
  createLineageRunningSessionResolver,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { readSessionParties } from '../../orchestration/addressing/session-party-reader'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import {
  localSessionParty,
  createStructuredSessionReachContext
} from '../../orchestration/mailbox/routing/structured-session-mail-address'
import {
  botChatForOpen,
  botChatMailReach,
  botChatMailReachNow,
  botChatTakingMail,
  botChatTakingMailNow,
  type BotChatMailReach
} from './bots-chat-reach'
export {
  botChatMailReach,
  botChatMailReachNow,
  botChatTakingMail,
  botChatTakingMailNow,
  type BotChatMailReach
}
import { refuseUndeliverableSessionRecipientWith } from './orchestration/messaging/session-recipient'
import { namedOrCallerBot } from './bots-caller-bot'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from '../../../bots/bot-background-run-records'

const BOT_CHATS_METHOD = defineMethod({
  name: 'bots.chats',
  permission: 'workspace',
  share: SHARE_BY_BOT,
  params: BotChats,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = namedOrCallerBot(params, context)
    // With the agent named, the claim only marks which row is the asking chat, so a paired client's
    // counts; a teammate's client asks from none (they reach every chat, rule 1).
    const asking = botShareScopeOf(context)
      ? undefined
      : (caller ?? (params.botId ? params.callerSessionId : undefined))
    return {
      bot: bot.name,
      chats: await readBotChats(
        runtime,
        bot,
        asking ?? null,
        params.all ?? false,
        params.excludeWorkers ? 'chats' : 'sessions'
      )
    }
  }
})

// Older clients need a successful empty count to clear their cached mailbox badge.
const BOT_CHATS_UNSEEN_METHOD = defineMethod({
  name: 'bots.chats.unseen',
  ...notShared('workspace'),
  params: null,
  handler: (): { unseen: Record<string, number> } => ({ unseen: {} })
})

/** A reveal marks a thread seen; a client that activates the chat's open tab itself says so here. */
const BOT_CHATS_SEEN_METHOD = defineMethod({
  name: 'bots.chats.seen',
  ...notShared('workspace'),
  params: BotChatsSeen,
  handler: (params, { runtime, callerScope }) => {
    params.sessionIds.forEach((sessionId) => runtime.markBotThreadSeen(sessionId, callerScope))
    return { ok: true as const }
  }
})

/** A bot by id or name (any case), read from the roster alone: no bot's waits or items are built. */
function botNamed(runtime: OrcaRuntimeService, selector: string): Bot {
  runtime.bots.assertEnabled()
  const bots = runtime.bots.list()
  const key = selector.toLowerCase()
  const bot =
    bots.find((entry) => entry.id === selector) ??
    bots.find((entry) => entry.name.toLowerCase() === key)
  if (!bot) {
    throw new InvalidArgumentError(`No bot named ${selector}`)
  }
  return bot
}

/** Gives a chat its tab back, whether it lost the tab (a restart can drop one) or was closed. */
const BOT_CHATS_OPEN_METHOD = defineMethod({
  name: 'bots.chats.open',
  ...notShared('workspace'),
  params: BotChatOpen,
  handler: async (params, context) => {
    const { runtime } = context
    const { bot, caller } = params.bot
      ? { bot: botNamed(runtime, params.bot), caller: undefined }
      : namedOrCallerBot(params, context)
    // A look-around run only reads; opening a tab changes the owner's workspace.
    const asking =
      caller ?? (context.pairedDeviceId === undefined ? params.callerSessionId : undefined)
    if (asking && runtime.lookAround?.botOfLook(asking)) {
      throw new InvalidArgumentError(LOOK_AROUND_REFUSAL)
    }
    const raw = params.chatId.trim()
    const chatId = raw.startsWith(BOT_CHAT_ID_PREFIX) ? raw.slice(BOT_CHAT_ID_PREFIX.length) : raw
    const chat = await botChatForOpen(runtime, bot, chatId)
    if (!chat) {
      throw new InvalidArgumentError(
        `${bot.name} has no chat ${chatId}. \`orca bot chats --bot ${quotePosixDoubleQuotedUnlessPlain(bot.name)} --all\` lists them.`
      )
    }
    // The window follows a listed chat only when asked (#5435); a paired device's own view isn't moved.
    const focus = params.focus === true && agentLaunchMovesHostWindow(context)
    await showBotSessionTab(runtime, bot, chat.sessionId, { activate: focus })
    if (focus) {
      runtime.focusLaunchedChatInHostWindow(
        folderWorkspaceKey(bot.folderWorkspaceId),
        chat.sessionId
      )
    }
    return { bot: bot.name, chatId, sessionId: chat.sessionId, title: chat.title, focused: focus }
  }
})

export const BOT_CHATS_METHODS = [
  BOT_CHATS_METHOD,
  BOT_CHATS_UNSEEN_METHOD,
  BOT_CHATS_SEEN_METHOD,
  BOT_CHATS_OPEN_METHOD,
  defineMethod({
    name: 'bots.chats.close',
    ...notShared('workspace'),
    params: BotChatCloseParams,
    handler: (params, context) => closeFinishedBotChat(context, params)
  })
]

/** A bot's chats on this host once the chat host is open; with `all`, its closed ones too. */
export function readBotChatsNow(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'lookAround'>,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  callerSessionId: string | null,
  all = false,
  view: 'chats' | 'sessions' = 'chats'
): BotChatRow[] {
  const rows = listBotChats(
    readAgentSessionRecordStore(),
    runtime.getOrchestrationDb(),
    bot,
    callerSessionId,
    runtime.lookAround,
    view
  )
  return all ? rows : rows.filter((row) => !row.closed)
}

/** A bot's chats on this host; with `all`, its closed ones too. */
export async function readBotChats(
  runtime: Pick<
    OrcaRuntimeService,
    'ensureStructuredAgentSessionHost' | 'getOrchestrationDb' | 'lookAround'
  >,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  callerSessionId: string | null,
  all = false,
  view: 'chats' | 'sessions' = 'chats'
): Promise<BotChatRow[]> {
  // The records live in the chat host, which opens lazily only when a persisted store exists.
  await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
    runtime.ensureStructuredAgentSessionHost()
  ).catch(() => undefined)
  return readBotChatsNow(runtime, bot, callerSessionId, all, view)
}

/** Bind a wait to the stable chat address even when its caller is a /clear successor. */
export async function callerBotChat(
  runtime: Pick<
    OrcaRuntimeService,
    'ensureStructuredAgentSessionHost' | 'getOrchestrationDb' | 'lookAround'
  >,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  caller: string
): Promise<{ id: string; sessionId: string } | null> {
  if (!isOrcaSessionId(caller)) {
    return null
  }
  await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
    runtime.ensureStructuredAgentSessionHost()
  ).catch(() => undefined)
  const root = createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
  const id = root(caller)
  // Every Home, the owner's or a teammate's, is not a side chat to bind to.
  if (
    botHomeRoots(bot, (sessionId) =>
      isOrcaSessionId(sessionId) ? root(sessionId) : sessionId
    ).has(id)
  ) {
    return null
  }
  const live = botChatTakingMailNow(runtime, bot, id)
  return live ? { id, sessionId: live.sessionId } : null
}

/** `bot list`'s count of a bot's chats, naming the asking one when it is among them. */
export function botChatsSummary(
  chats: readonly BotChatRow[]
): NonNullable<BotRosterEntry['chats']> {
  const self = chats.find((chat) => chat.self)
  return {
    count: chats.length,
    home: chats.some((chat) => chat.home),
    ...(self ? { current: { home: self.home, title: self.title } } : {})
  }
}

/** No turn and no provider session: older chats with history predate `lastTurn` but have a session. */
export function botChatRecordEmpty(record: AgentSessionConversationView): boolean {
  return (
    !record.lastTurn &&
    record.providerHandleChain.length === 0 &&
    !record.conversationName &&
    !record.forkedFrom
  )
}

/** A record's row as the bot's chat list shows it, listed by its lineage's root; null for a record
 *  that is not an Orca chat or was cleared into a successor. Whether it takes mail is the caller's. */
export function botChatRecordRow(
  record: AgentSessionConversationView,
  rootOf: (id: string) => string,
  /** Each Home's /clear root, by whose Home it is. */
  homeRoots: ReadonlyMap<string, BotHomeOf>
): Omit<BotChatRow, 'self' | 'closed'> | null {
  if (!isOrcaSessionId(record.sessionId) || clearedInto(record) !== null) {
    return null
  }
  const id = rootOf(record.sessionId)
  const turn = record.lastTurn
  const homeOf = homeRoots.get(id)
  return {
    id,
    title: record.conversationName ?? null,
    lastActivityAt: turn?.at ?? record.updatedAt,
    lastAsked: turn?.prompt ?? null,
    lastSaid: turn?.reply ?? null,
    home: homeOf !== undefined,
    ...(homeOf ? { homeOf } : {})
  }
}

/** The rows of `bots.chats`: the bot's home chats from the store's workspace index, each lineage walked
 *  once and every chat's party read in one query. */
export function listBotChats(
  store: AgentSessionRecordReader | null,
  db: OrchestrationDb,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  callerSessionId: string | null,
  /** Look around and Tidy-up run as conversations in the bot's home, but are never chats. */
  backgroundRuns: BotBackgroundRuns,
  view: 'chats' | 'sessions' = 'chats'
): BotChatRow[] {
  if (!store) {
    return []
  }
  // A /clear keeps the conversation's address at its root, so each lineage is listed once, by that.
  const root = createCanonicalOrcaSessionResolver(store)
  const rootOf = (id: string | null) => (id && isOrcaSessionId(id) ? root(id) : null)
  const self = rootOf(callerSessionId)
  const rootOfChat = (id: string) => rootOf(id) ?? id
  const homes = botHomeRoots(bot, rootOfChat)
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const running = createLineageRunningSessionResolver(store)
  const rows = (store.listRecordsInWorkspace?.(home) ?? store.listRecords()).flatMap((record) => {
    const row =
      botOfHomeWorkspace([bot], record.location.workspaceId) &&
      !isBotBackgroundRun(backgroundRuns, record)
        ? botChatRecordRow(record, rootOfChat, homes)
        : null
    const sessionId = record.sessionId
    return row && isOrcaSessionId(sessionId) ? [{ record, row, sessionId }] : []
  })
  // One party read for the chats running here, keyed by the /clear root the party resolver asks for;
  // another host's chat, or one that can't be verified, is judged without this host's rows.
  const parties = readSessionParties(
    db,
    rows.flatMap(({ row, sessionId }) => (running(sessionId).kind === 'here' ? [row.id] : []))
  )
  const context = { ...createStructuredSessionReachContext(store, parties), running }
  return rows
    .filter(({ sessionId }) => {
      if (view === 'sessions') {
        return true
      }
      const party = localSessionParty(running(sessionId), parties, store)
      return party === undefined || party?.terminalHandle === null
    })
    .map(({ row, sessionId }): BotChatRow => {
      const recipient = { sessionId, address: formatOrcaSessionAddress(sessionId) }
      // The delivery check itself, so a picker lists exactly the chats mail would reach.
      const refusal = refuseUndeliverableSessionRecipientWith(context, recipient, store)
      return {
        ...row,
        self: row.id === self,
        closed: refusal !== null,
        ...(refusal ? { reason: refusal.unreachable ?? 'unverifiable' } : {})
      }
    })
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}
