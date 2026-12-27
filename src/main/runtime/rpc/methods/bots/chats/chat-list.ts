import type { Bot } from '#shared/bot-types'
import type { BotChatRow } from '#shared/bots/chats/bot-chat-row'
import { botHomeRoots, type BotHomeOf } from '#shared/bots/chats/bot-home-of'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { BotRosterEntry } from '#shared/bot-roster'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  formatOrcaSessionAddress,
  isOrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { createCanonicalOrcaSessionResolver } from '../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import {
  clearedInto,
  createLineageRunningSessionResolver,
  readAgentSessionRecordStore,
  type AgentSessionRecordReader
} from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { readSessionParties } from '../../../../orchestration/addressing/session-party-reader'
import { ensurePersistedStructuredAgentSessionHostUnlessRefused } from '../../../../agent-session/installation/structured-agent-session-host-refusal'
import {
  localSessionParty,
  createStructuredSessionReachContext
} from '../../../../orchestration/mailbox/routing/structured-session-mail-address'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botChatTakingMailNow } from './chat-reach'
import { refuseUndeliverableSessionRecipientWith } from '../../orchestration/messaging/session-recipient'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  isBotBackgroundRun,
  type BotBackgroundRuns
} from '../../../../../bots/automations/bot-background-run-records'

/** A bot's chats on this host once the chat host is open; with `all`, its closed ones too. */
export function readBotChatsNow(
  runtime: Pick<OrcaRuntimeService, 'getOrchestrationDb' | 'lookAround'>,
  bot: Pick<Bot, 'folderWorkspaceId' | 'chatSessionId' | 'shares'>,
  callerSessionId: string | null,
  all = false,
  view: 'chats' | 'sessions' = 'chats',
  includeHostTabs = false
): BotChatRow[] {
  const rows = listBotChats(
    readAgentSessionRecordStore(),
    runtime.getOrchestrationDb(),
    bot,
    callerSessionId,
    runtime.lookAround,
    view,
    includeHostTabs ? getStructuredAgentSessionHost()?.tabs.isSessionTabVisible : undefined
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
  view: 'chats' | 'sessions' = 'chats',
  includeHostTabs = false
): Promise<BotChatRow[]> {
  // The records live in the chat host, which opens lazily only when a persisted store exists.
  await ensurePersistedStructuredAgentSessionHostUnlessRefused(() =>
    runtime.ensureStructuredAgentSessionHost()
  ).catch(() => undefined)
  return readBotChatsNow(runtime, bot, callerSessionId, all, view, includeHostTabs)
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
    ...(turn
      ? {
          lastTurn: {
            state: turn.state,
            at: turn.at,
            ...(turn.outcome ? { outcome: turn.outcome } : {})
          }
        }
      : {}),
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
  view: 'chats' | 'sessions' = 'chats',
  isTabVisible?: (sessionId: string) => boolean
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
      const local = refusal === null || refusal.unreachable === 'ended'
      return {
        ...row,
        self: row.id === self,
        closed: refusal !== null,
        ...(local && isTabVisible ? { tab: isTabVisible(sessionId) } : {}),
        ...(refusal ? { reason: refusal.unreachable ?? 'unverifiable' } : {})
      }
    })
    .sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}
