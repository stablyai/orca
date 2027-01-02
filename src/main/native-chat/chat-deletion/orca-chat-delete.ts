// The user's Delete chat: stop the chat, then one locked store commit forgets every session of its
// /clear lineage and writes its tombstone. From then on nothing opens, sends to, lists or adopts it;
// its journal rows page out in the background. Workers it started, memory, items, connector threads
// and the agent's own transcript stay.
import { dropMcpAppModelContext } from '../mcp-apps/mcp-app-model-context'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import type { OrcaChatDeleteResult } from '../../../shared/agent-session/chat-deletion/orca-chat-delete'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { dropUnreadBotRequests } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { isBotOwnChat } from '../../bots/chats/bot-own-chat'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { handOverBotChatToHome } from '../../bots/runs/bot-side-chat-handover'
import type { Bot } from '../../../shared/bot-types'
import { withoutBotHome } from '../../../shared/bots/chats/bot-home-of'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { deleteAgentCopies, isCopyAgent } from './agent-chat-copies'
import type { DeletedChatConversation } from './deleted-chats'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { historyRowOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import {
  chatConversations,
  historyOwnershipKeys,
  ownershipKey
} from '../agent-session-wire/host/structured-provider-session-ownership'
import { dropOffers } from '../../bots/connectors/bot-offered-files'
import { forgetHostChatFiles } from '../chat-files/chat-file-cleanup'
import { withdrawClientAsksOf } from '../../runtime/orchestration/federation/client-asks/client-ask-queue'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import { retireChatRuns } from '../../runtime/orchestration/db/runs/retired-coordinator-runs'
import {
  dropListedProviderRelay,
  keptProviderRelay
} from '../../provider-relay/app-provider-relays'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'
import {
  codexRootThreadIds,
  stopKeptAgent
} from '../agent-session-wire/termination/structured-agent-session-kept-agent-stop'
import { holdClosedStructuredAgentSessionSends } from '../agent-session-wire/delivery/structured-agent-session-queued-pause'
import { withdrawUnsettledQueuedMessages } from '../agent-session-wire/delivery/structured-agent-session-queued-stop'
import { queuedByPersonInOrca } from '../agent-session-journal/queued-messages/queued-message-table'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

type ChatHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

// A send that reopens the chat between its stop and the commit is stopped again, this many times.
const STOP_ATTEMPTS = 3
const START_END_MS = 5_000

/** The chat a session belongs to: every record its /clear lineage shares, keyed by its first. */
function chatLineage(
  host: ChatHost,
  sessionId: string
): { root: string; records: AgentSessionRecord[] } | null {
  const { store } = host.deps
  if (!store.getRecord(sessionId) && store.chatMove(sessionId)?.state !== 'moved') {
    return null
  }
  const resolve = createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
  const rootOf = (id: string) => (isOrcaSessionId(id) ? resolve(id) : id)
  const root = rootOf(sessionId)
  return {
    root,
    records: store.listRecords('deletion').filter((record) => rootOf(record.sessionId) === root)
  }
}

/** Every conversation the leaving chats hold, active or past, except any another saved chat still holds. */
function conversationsHeldOnlyBy(
  store: ChatHost['deps']['store'],
  leavingIds: readonly string[]
): DeletedChatConversation[] {
  const leaving = new Map(
    leavingIds.flatMap((id) => {
      const chat = store.getConversation(id)
      return chat ? chatConversations(chat).map((held) => [ownershipKey(held), held] as const) : []
    })
  )
  const heldElsewhere = ({ provider, providerSessionId }: DeletedChatConversation) => {
    // Providers listed under one row agent name the same conversation.
    const rowAgents = structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []
    return [provider, ...rowAgents.flatMap(historyRowOwners)].some((owner) =>
      store
        .conversationIdsKeyedBy(
          historyOwnershipKeys,
          ownershipKey({ provider: owner, providerSessionId })
        )
        .some((id) => !leavingIds.includes(id))
    )
  }
  return [...leaving.values()].filter((held) => !heldElsewhere(held))
}

/** A worker chat an orchestration still waits on settles through its record. */
const ownsOpenDispatch = (host: ChatHost, records: readonly AgentSessionRecord[]): boolean =>
  records.some((record) => host.deps.hasOpenDispatch?.(record) === true)

/** Holds every session's conversation lane, in a fixed order so two deletes never deadlock. */
function inLanes<T>(
  host: ChatHost,
  sessionIds: readonly string[],
  work: () => Promise<T>
): Promise<T> {
  const [first, ...rest] = [...sessionIds].sort()
  return first === undefined ? work() : host.serialize(first, () => inLanes(host, rest, work))
}

type Commit = 'forgotten' | 'reopened' | 'refused' | 'worker'

/** Inside every lane nothing can load the chat or start a turn: forget the lineage in one commit. */
function commitChatDeletion(
  host: ChatHost,
  chatId: string,
  records: readonly AgentSessionRecord[],
  /** Its whole bot goes: an orchestration waiting on it hears that instead, and the copies go later. */
  deletedBot?: Bot
): Promise<Commit> {
  const sessionIds = records.map((record) => record.sessionId)
  return inLanes(host, sessionIds, async (): Promise<Commit> => {
    if (sessionIds.some(host.hasSession)) {
      return 'reopened'
    }
    // Read again in the lanes: a send since the first read may have added a provider conversation.
    const current = sessionIds.flatMap((id) => host.deps.store.getRecord(id) ?? [])
    if (!deletedBot && ownsOpenDispatch(host, current)) {
      return 'worker'
    }
    const forgotten = await host.deps.store
      .forgetChat({
        chatId,
        sessionIds,
        conversations: () => conversationsHeldOnlyBy(host.deps.store, sessionIds),
        copiesOwed: deletedBot && {
          botId: deletedBot.id,
          tries: 0,
          // A cut delete goes on later, and somebody may have gone on in the chat in between.
          deletedAt: deletedBot.deleting ? deletedBot.deleting.at : Date.now()
        }
      })
      .catch((error: unknown) => {
        console.warn('[chat-delete] the chat store refused the delete', error)
        return false
      })
    if (!forgotten) {
      return 'refused'
    }
    // Lists, usage-limit stops and phones read the status feed, which would keep the rows.
    host.mutations.removeStatus(
      records.map(({ sessionId, provider }) => ({ sessionId, agent: provider }))
    )
    return 'forgotten'
  })
}

/** Pauses the queue before stopping the provider so stopping a turn cannot dispatch it. Mail, automation
 *  and connector cards are withdrawn, which settles their senders; a person's text has no other copy,
 *  so it stays, paused, until the delete commits. */
async function holdQueuedFollowUpsForDelete(host: ChatHost, sessionId: string): Promise<void> {
  await withdrawUnsettledQueuedMessages(host, sessionId, {
    before: (journal) =>
      holdClosedStructuredAgentSessionSends(host.deps, sessionId, journal, { mark: 'always' }),
    matches: (card) => !queuedByPersonInOrca(card) || card.body.connectorDelivery !== undefined
  })
}

/** Stops each session of the chat, holding queued follow-ups first and covering unopened kept Codex runs,
 *  and closes its tab in every person's list on every client: a deleted chat can't stay open anywhere. */
async function stopChat(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  records: readonly AgentSessionRecord[]
): Promise<boolean> {
  for (const { sessionId } of records) {
    if (host.hasSession(sessionId) && !host.deps.store.chatMove(sessionId)) {
      await holdQueuedFollowUpsForDelete(host, sessionId)
    }
  }
  for (const record of records) {
    const { sessionId } = record
    if (
      host.hasSession(sessionId) ||
      host.reads.agentStarting(sessionId) ||
      host.tabs.isSessionTabVisible(sessionId) ||
      runtime.parts.chats.chatTabPeople(sessionId).length > 1
    ) {
      if (record.provider === 'codex') {
        const rootThreadIds = codexRootThreadIds(host.deps.store.getRecord(sessionId) ?? record)
        await host.serialize(sessionId, async () => {
          await host.deps.adapter.prepareChatDelete?.(sessionId, rootThreadIds)
        })
      }
      const closed = await closeStructuredAgentSessionChild(sessionId, {
        evictedBy: 'chat-delete',
        runtime,
        chatGone: true,
        skipBotHandover: true
      })
      // A chat still starting stops once its start has ended, which a stuck agent may never do.
      const { whenStartEnds = Promise.resolve(false) } = closed
      if (!closed.stopped && !(await withTimeout(whenStartEnds, START_END_MS, false))) {
        console.warn('[chat-delete] could not stop the chat', closed.reason)
        return false
      }
    }
    if (record.provider === 'codex') {
      const current = host.deps.store.getRecord(sessionId) ?? record
      if (
        (providerRelayPlacedRun(current) || keptProviderRelay(sessionId)) &&
        !(await stopKeptAgent(current))
      ) {
        console.warn('[chat-delete] could not stop a kept Codex chat', sessionId)
        return false
      }
    }
  }
  return true
}

/** A teammate's Home deletes like any chat; its pointer goes too, by the whole /clear chain read
 *  before the delete, so their next open starts a new one. */
async function forgetDeletedHome(
  runtime: OrcaRuntimeService,
  bot: Bot,
  records: readonly AgentSessionRecord[]
): Promise<void> {
  const deleted = new Set(records.map((record) => record.sessionId))
  if (withoutBotHome(bot, deleted).shares === bot.shares) {
    return
  }
  await runtime.parts.bots.records
    .update(bot.id, (saved) => withoutBotHome(saved, deleted))
    .catch((error: unknown) => console.warn('[chat-delete] could not forget a deleted Home', error))
}

/** Clears what phones and paired computers still wait on from it. */
function settleDeletedChat(
  runtime: OrcaRuntimeService,
  records: readonly AgentSessionRecord[]
): void {
  runtime.parts.threads.dropDeletedChats()
  void dropOffers((offer) => records.some(({ sessionId }) => sessionId === offer.sessionId)).catch(
    () => undefined
  )
  for (const record of records) {
    runtime.parts.events.mobileNotifications.reconcileStructuredQuestionAttention(
      record.location,
      record.sessionId,
      null
    )
  }
  // What it asked agents on paired computers is withdrawn: no one is left to read the answers.
  withdrawClientAsksOf(
    sharedDatabaseLookup(runtime),
    records.map((record) => `${ORCA_SESSION_ADDRESS_PREFIX}${record.sessionId}`)
  )
}

/** Share one lookup only within synchronous cleanup. Handover can change Run bindings. */
function sharedDatabaseLookup(runtime: OrcaRuntimeService) {
  let db: OrchestrationDb | null | undefined
  return {
    getExistingOrchestrationDb: () => {
      if (db === undefined) {
        db = runtime.parts.orchestration.getExistingOrchestrationDb()
      }
      return db
    }
  }
}

function retireDeletedChat(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  records: readonly AgentSessionRecord[]
): void {
  const cleanup = sharedDatabaseLookup(runtime)
  for (const record of records) {
    // It never reads for its Runs again: their open worker asks are told now.
    // After a bot handover no Run is bound here, so this only covers an early return.
    retireChatRuns(cleanup, record.sessionId)
    // An agent the terminal host still keeps for it (or its kept output) goes with it.
    dropListedProviderRelay(record.sessionId)
    dropMcpAppModelContext(record.sessionId)
  }
  // Remove Orca-owned per-chat files sequentially in the background to bound filesystem concurrency.
  void (async () => {
    for (const record of records) {
      await forgetHostChatFiles(host, record).catch(() => {})
    }
  })()
}

async function stopAndForget(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  chat: { root: string; records: AgentSessionRecord[] },
  deletedBot?: Bot
): Promise<Commit> {
  let committed: Commit = 'reopened'
  for (let attempt = 0; attempt < STOP_ATTEMPTS && committed === 'reopened'; attempt++) {
    if (!(await stopChat(runtime, host, chat.records))) {
      return 'refused'
    }
    committed = await commitChatDeletion(host, chat.root, chat.records, deletedBot)
  }
  return committed
}

async function writableChatHost(runtime: OrcaRuntimeService): Promise<ChatHost | null> {
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  return host && !host.deps.store.readOnly ? host : null
}

/** This bot's chats, its Home and room chats included; never a worker running in its home, nor a chat
 *  whose /clear chain reaches out of it. Refuses when the chats can't be deleted. */
export async function readBotChats(runtime: OrcaRuntimeService, bot: Bot) {
  const host = await writableChatHost(runtime)
  if (!host) {
    throw new BotFailureError('deleteChatsUnavailable')
  }
  const { store } = host.deps
  const reader = readAgentSessionRecordStore()
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const rootOf = createCanonicalOrcaSessionResolver(reader)
  const byRoot = new Map<string, AgentSessionRecord[]>()
  for (const record of store.listRecords('deletion')) {
    const { sessionId } = record
    const root = isOrcaSessionId(sessionId) ? rootOf(sessionId) : sessionId
    const records = byRoot.get(root) ?? []
    byRoot.set(root, records)
    records.push(record)
  }
  const chats = [...byRoot].flatMap(([root, records]) =>
    records.every(({ location }) => location.workspaceId === home) &&
    records.some(({ sessionId }) => {
      const chat = store.getConversation(sessionId)
      return (
        isBotGroupMemberSession(sessionId) || (reader && chat && isBotOwnChat(chat, db, reader))
      )
    })
      ? [{ root, records }]
      : []
  )
  return { host, chats }
}

type BotChats = Awaited<ReturnType<typeof readBotChats>>

const conversationsOf = ({ host, chats }: BotChats) =>
  chats.flatMap(({ records }) =>
    records.flatMap(({ sessionId }) => {
      const chat = host.deps.store.getConversation(sessionId)
      return chat ? chatConversations(chat) : []
    })
  )

/** The agents that list a conversation of these chats in a history of their own, which stays. */
export const agentsKeepingCopies = (chats: BotChats): string[] =>
  [...new Set(conversationsOf(chats).map(({ provider }) => provider))]
    .filter(
      (agent) =>
        !isCopyAgent(agent) &&
        structuredAgentRuntimeMetadata(agent)?.sessionHistory.rowAgents.length
    )
    .sort()

/** Whether no agent of these chats is coming up any more: until then they can't be deleted. */
export function botChatStartsEnded({ host, chats }: BotChats): Promise<boolean> {
  const ids = chats.flatMap(({ records }) => records.map(({ sessionId }) => sessionId))
  const ended = Promise.all(ids.map(host.reads.startAttemptsEnded))
  return withTimeout(ended.then(Boolean), START_END_MS, false)
}

/** Deletes a deleted bot's chats: nothing is handed on. What copies they leave is saved with them. */
export async function deleteBotChats(
  runtime: OrcaRuntimeService,
  bot: Bot,
  { host, chats }: BotChats
): Promise<void> {
  for (const chat of chats) {
    if ((await stopAndForget(runtime, host, chat, bot)) !== 'forgotten') {
      throw new BotFailureError('deleteUnfinished')
    }
    settleDeletedChat(runtime, chat.records)
    retireDeletedChat(runtime, host, chat.records)
  }
}

/** A kept bot's chats that are gone leave their copies where they are. */
export const keepOwedCopies = (store: ChatHost['deps']['store'], botId: string): Promise<void> =>
  store.noteCopies(store.deletedChats.takeOwing((id) => id === botId))

const COPY_TRIES = 3

/** Deletes the copies a removed bot's chats left in Claude Code and Codex: once after its delete, and for
 *  one in use or refused once at each of the next starts, for every bot no longer saved. */
export async function deleteOwedCopies(runtime: OrcaRuntimeService, only?: string): Promise<void> {
  const store = (await writableChatHost(runtime))?.deps.store
  if (!store) {
    return
  }
  const profile = runtime.parts.host.requireStore()
  const saved = profile.getBotsIncludingPending()
  // A bot can be gone from memory only, its removal not saved: it is back at the next start, so its copies stay.
  await profile.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
  const owing = store.deletedChats.takeOwing(
    (id) => (!only || id === only) && !saved.some((bot) => bot.id === id)
  )
  for (const [botId, chats] of Map.groupBy(owing, ({ copiesOwed }) => copiesOwed.botId)) {
    const copies = chats.flatMap(({ conversations, copiesOwed: { deletedAt } }) =>
      conversations.flatMap(({ provider, providerSessionId: id }) =>
        isCopyAgent(provider) ? { agent: provider, id, deletedAt } : []
      )
    )
    const leaving = new Set(chats.flatMap((chat) => chat.sessionIds))
    const agents = await deleteAgentCopies(runtime, store, leaving, copies)
    const tries = chats[0].copiesOwed.tries + 1
    const again = agents.length > 0 && tries < COPY_TRIES
    await store.noteCopies(chats, again ? tries : undefined)
    runtime.parts.bots.notifyCopiesLeft(botId, agents)
  }
}

/** Deletes the chat `sessionId` belongs to, stopping it first when it runs. */
export async function deleteOrcaChat(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<OrcaChatDeleteResult> {
  const host = await writableChatHost(runtime)
  if (!host) {
    return { outcome: 'refused', reason: 'unavailable' }
  }
  const chat = chatLineage(host, sessionId)
  if (!chat) {
    return { outcome: 'refused', reason: 'not-found' }
  }
  // A group room routes its messages to each member's session, so a member's chat isn't one to delete.
  if (chat.records.some((record) => isBotGroupMemberSession(record.sessionId))) {
    return { outcome: 'refused', reason: 'group' }
  }
  const bot = botOfSession(runtime.parts.bots.records, chat.root)
  // A managed agent's live Home is where its mail and connectors land; it is not deleted.
  if (chat.records.some((record) => record.sessionId === bot?.chatSessionId)) {
    return { outcome: 'refused', reason: 'home' }
  }
  const chatTitle =
    chat.records.findLast((record) => record.conversationName)?.conversationName ?? null
  // Before any stop, so a refused delete never interrupts a worker's turn.
  if (ownsOpenDispatch(host, chat.records)) {
    return { outcome: 'refused', reason: 'workers' }
  }
  const committed = await stopAndForget(runtime, host, chat)
  if (committed !== 'forgotten') {
    return { outcome: 'refused', reason: committed === 'worker' ? 'workers' : 'unavailable' }
  }
  settleDeletedChat(runtime, chat.records)
  if (bot) {
    await forgetDeletedHome(runtime, bot, chat.records)
    const currentBot = runtime.parts.bots.records.list().find((entry) => entry.id === bot.id) ?? bot
    await handOverBotChatToHome(runtime, currentBot, {
      sessionIds: chat.records.map((r) => r.sessionId),
      chatId: chat.root,
      chatTitle,
      reason: 'deleted'
    })
  }
  retireDeletedChat(runtime, host, chat.records)
  if (bot) {
    for (const record of chat.records) {
      // Mail it never read goes unanswered, and its senders hear so.
      await dropUnreadBotRequests(runtime, bot.id, 'chat-deleted', record.sessionId)
    }
  }
  return { outcome: 'deleted' }
}
