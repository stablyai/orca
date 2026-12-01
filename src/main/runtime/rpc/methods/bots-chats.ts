import { SHARE_BY_BOT } from '../../../../shared/bots/bot-share-rpc-methods'
// `bots.chats`: a bot's chats that mail can reach, newest first, so a bot can pick one by title and
// last ask and send it `--chat <id>`.
import { isBotAgent, type Bot } from '../../../../shared/bot-types'
import type { BotChatRow } from '../../../../shared/bots/bot-chat-row'
import { botHomeRoots, type BotHomeOf } from '../../../../shared/bots/bot-home-of'
import type { AgentSessionConversationView } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { BotRosterEntry } from '../../../../shared/bot-roster'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { BotChatOpen, BotChats, BotChatsSeen } from '../../../../shared/rpc-contract/bots-params'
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
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import {
  createStructuredSessionReachContext,
  structuredSessionMailReach,
  type StructuredSessionReachContext
} from '../../orchestration/mailbox/routing/structured-session-mail-address'
import { refuseUndeliverableSessionRecipientWith } from './orchestration/messaging/session-recipient'
import { namedOrCallerBot } from './bots-caller-bot'
import { botShareScopeOf } from '../../../bots/team-share/bot-share-chats'
import { defineMethod, InvalidArgumentError, notShared } from '../core'
import {
  agentPendingApproval,
  type AgentPendingApproval
} from '../../../../shared/agent-session/requests/prompts/agent-session-pending-approval'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from '../../../bots/bot-background-run-records'

type PendingApprovalOf = (sessionId: string) => AgentPendingApproval | null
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
    const shareScope = botShareScopeOf(context)
    const asking = shareScope
      ? undefined
      : (caller ?? (params.botId ? params.callerSessionId : undefined))
    return {
      bot: bot.name,
      chats: await readBotChats(runtime, bot, asking ?? null, params.all ?? false, !shareScope)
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

/** Gives a chat that lost its tab (a restart can drop one) its tab back, so its owner can open it. */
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
    const chat = await botChatTakingMail(runtime, bot, chatId)
    if (!chat) {
      throw new InvalidArgumentError(
        `${bot.name} has no open chat ${chatId}. \`orca bot chats --bot ${bot.name}\` lists them.`
      )
    }
    const provider = readAgentSessionRecordStore()?.getRecord(chat.sessionId)?.provider
    const agent = provider && isBotAgent(provider) ? provider : bot.agent
    // The window follows a listed chat only when asked (#5435); a paired device's own view isn't moved.
    const focus = params.focus === true && agentLaunchMovesHostWindow(context)
    await showBotSessionTab(runtime, { ...bot, agent }, chat.sessionId, { activate: focus })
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
  BOT_CHATS_OPEN_METHOD
]

/** A bot's chats on this host; with `all`, its closed ones (earlier Home Chats) too. */
export async function readBotChats(
  runtime: Pick<
    OrcaRuntimeService,
    'ensureStructuredAgentSessionHost' | 'getOrchestrationDb' | 'lookAround'
  >,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  callerSessionId: string | null,
  all = false,
  includePendingApproval = false
): Promise<BotChatRow[]> {
  // The records live in the chat host, which opens lazily.
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  const chatHost = includePendingApproval ? getStructuredAgentSessionHost() : null
  const rows = listBotChats(
    readAgentSessionRecordStore(),
    runtime.getOrchestrationDb(),
    bot,
    callerSessionId,
    runtime.lookAround,
    (sessionId) => agentPendingApproval(chatHost?.publishedWork(sessionId)?.actionablePrompts)
  )
  return all ? rows : rows.filter((row) => !row.closed)
}

/** One of a bot's chats that takes mail, by the id `orca bot chats` prints, with the session running
 *  it now (a /clear moves it on); null when the bot has no such chat or it was closed. */
export async function botChatTakingMail(
  runtime: Pick<
    OrcaRuntimeService,
    'ensureStructuredAgentSessionHost' | 'getOrchestrationDb' | 'lookAround'
  >,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  id: string
): Promise<{ title: string | null; sessionId: string } | null> {
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
  return botChatTakingMailNow(runtime, bot, id)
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
  await runtime.ensureStructuredAgentSessionHost().catch(() => undefined)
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

/** Recheck the named chat after an awaited attachment claim, before committing its mail. */
export function botChatTakingMailNow(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'lookAround'>,
  bot: Pick<Bot, 'folderWorkspaceId'>,
  id: string
): { title: string | null; sessionId: string } | null {
  const store = readAgentSessionRecordStore()
  const record = store?.getRecord(id)
  if (!store || !record || !isOrcaSessionId(id)) {
    return null
  }
  const reach = structuredSessionMailReach(store, record, runtime.getOrchestrationDb())
  if (reach.kind !== 'reachable') {
    return null
  }
  const live = reach.session
  const root = createCanonicalOrcaSessionResolver(store)
  if (
    !isOrcaSessionId(live.sessionId) ||
    root(live.sessionId) !== id ||
    !botOfHomeWorkspace([bot], live.location.workspaceId) ||
    isBotBackgroundRun(runtime.lookAround, live)
  ) {
    return null
  }
  return { title: live.conversationName ?? null, sessionId: live.sessionId }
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

export function listBotChats(
  store: AgentSessionRecordReader | null,
  db: OrchestrationDb,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  callerSessionId: string | null,
  /** Look around and Tidy-up run as conversations in the bot's home, but are never chats. */
  backgroundRuns: BotBackgroundRuns,
  pendingApproval?: PendingApprovalOf
): BotChatRow[] {
  if (!store) {
    return []
  }
  return listBotChatsWith(
    createStructuredSessionReachContext(store, db),
    store,
    bot,
    callerSessionId,
    backgroundRuns,
    pendingApproval
  )
}

/** The rows of `bots.chats`, each lineage walked and each party resolved once through `context`, so a
 *  caller judging the same chats again in the same synchronous pass reuses that work. */
export function listBotChatsWith(
  context: StructuredSessionReachContext,
  store: AgentSessionRecordReader,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  callerSessionId: string | null,
  backgroundRuns: BotBackgroundRuns,
  /** A live chat's oldest approval waiting on a person, by its current session id. */
  pendingApproval?: PendingApprovalOf
): BotChatRow[] {
  // A /clear keeps the conversation's address at its root, so each lineage is listed once, by that.
  const root = createCanonicalOrcaSessionResolver(store)
  const rootOf = (id: string | null) => (id && isOrcaSessionId(id) ? root(id) : null)
  const self = rootOf(callerSessionId)
  const rootOfChat = (id: string) => rootOf(id) ?? id
  const homes = botHomeRoots(bot, rootOfChat)
  return store
    .listRecords()
    .flatMap((record): BotChatRow[] => {
      const row =
        botOfHomeWorkspace([bot], record.location.workspaceId) &&
        !isBotBackgroundRun(backgroundRuns, record)
          ? botChatRecordRow(record, rootOfChat, homes)
          : null
      if (!row || !isOrcaSessionId(record.sessionId)) {
        return []
      }
      const recipient = {
        sessionId: record.sessionId,
        address: formatOrcaSessionAddress(record.sessionId)
      }
      // The delivery check itself, so a picker lists exactly the chats mail would reach.
      const refusal = refuseUndeliverableSessionRecipientWith(context, recipient, store)
      const approval = refusal ? null : pendingApproval?.(record.sessionId)
      return [
        {
          ...row,
          self: row.id === self,
          closed: refusal !== null,
          ...(refusal ? { reason: refusal.unreachable ?? 'unverifiable' } : {}),
          ...(approval ? { pendingApproval: approval } : {})
        }
      ]
    })
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}
