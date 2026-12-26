// The user's Delete chat: stop the chat, then one locked store commit forgets every session of its
// /clear lineage and writes its tombstone. From then on nothing opens, sends to, lists or adopts it;
// its journal rows page out in the background. An opted-in provider history action uses the tombstone.
import { dropMcpAppModelContext } from '../mcp-apps/mcp-app-model-context'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import type {
  OrcaChatDeleteOptions,
  OrcaChatDeleteResult,
  ProviderHistoryAction,
  ProviderHistoryChange
} from '#shared/agent-session/chat-deletion/orca-chat-delete'
import {
  applyDeletedChatProviderHistory,
  availableHistoryOptions,
  eligibleHistoryActions,
  historyIsExclusive
} from './chat-provider-history'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { dropUnreadBotRequests } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { botOfSession } from '../../bots/chats/bot-session-tabs'
import { handOverBotChatToHome } from '../../bots/runs/bot-side-chat-handover'
import type { Bot } from '../../../shared/bot-types'
import { withoutBotHome } from '../../../shared/bots/chats/bot-home-of'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { DeletedChat, DeletedChatConversation } from './deleted-chats'
import { stopChat } from './orca-chat-delete-stop'
import { structuredAgentRuntimeMetadata } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { historyRowOwners } from '../../ai-vault/structured-sessions/history-row-ownership-lookup'
import {
  chatConversations,
  historyOwnershipKeys,
  ownershipKey
} from '../agent-session-wire/host/structured-provider-session-ownership'
import { forgetHostChatFiles } from '../chat-files/chat-file-cleanup'
import { withdrawClientAsksOf } from '../../runtime/orchestration/federation/client-asks/client-ask-queue'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import { retireChatRuns } from '../../runtime/orchestration/db/runs/retired-coordinator-runs'
import { dropListedProviderRelay } from '../../provider-relay/app-provider-relays'

type ChatHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

// A send that reopens the chat between its stop and the commit is stopped again, this many times.
const STOP_ATTEMPTS = 3

/** The chat a session belongs to: every record its /clear lineage shares, keyed by its first. */
function chatLineage(
  host: ChatHost,
  sessionId: string
): { root: string; records: AgentSessionRecord[] } | null {
  const { store } = host.deps
  if (!store.getRecord(sessionId)) {
    return null
  }
  const resolve = createCanonicalOrcaSessionResolver(readAgentSessionRecordStore())
  const rootOf = (id: string) => (isOrcaSessionId(id) ? resolve(id) : id)
  const root = rootOf(sessionId)
  return {
    root,
    records: store.listRecords().filter((record) => rootOf(record.sessionId) === root)
  }
}

type ChatStore = ChatHost['deps']['store']

function heldConversations(
  store: ChatStore,
  sessionIds: readonly string[]
): DeletedChatConversation[] {
  return [
    ...new Map(
      sessionIds.flatMap((id) => {
        const chat = store.getConversation(id)
        return chat
          ? chatConversations(chat).map((held) => [ownershipKey(held), held] as const)
          : []
      })
    ).values()
  ]
}

function heldElsewhere(
  store: ChatStore,
  leavingIds: readonly string[],
  { provider, providerSessionId }: DeletedChatConversation
): boolean {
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

function providerHistoryIsExclusive(
  store: ChatStore,
  leavingIds: readonly string[],
  conversations: readonly DeletedChatConversation[]
): boolean {
  return (
    !conversations.some((held) => heldElsewhere(store, leavingIds, held)) &&
    historyIsExclusive(store.listRecords(), leavingIds, conversations)
  )
}

export async function readOrcaChatDeleteOptions(
  runtime: OrcaRuntimeService,
  sessionId: string
): Promise<OrcaChatDeleteOptions> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  const chat = host && chatLineage(host, sessionId)
  if (!host || !chat || host.deps.store.readOnly) {
    return { actions: [] }
  }
  const sessionIds = chat.records.map((record) => record.sessionId)
  const conversations = heldConversations(host.deps.store, sessionIds)
  return providerHistoryIsExclusive(host.deps.store, sessionIds, conversations)
    ? availableHistoryOptions(runtime, chat.records, conversations)
    : { actions: [] }
}

async function finishProviderHistory(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  chat: DeletedChat,
  action: ProviderHistoryChange
): Promise<OrcaChatDeleteResult> {
  const complete = await applyDeletedChatProviderHistory(runtime, chat, action, () =>
    providerHistoryIsExclusive(host.deps.store, chat.sessionIds, chat.conversations)
  )
  return { outcome: 'deleted', providerHistory: complete ? 'complete' : 'pending' }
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

type Commit = 'forgotten' | 'reopened' | 'refused' | 'worker' | 'provider-history-unavailable'

/** Inside every lane nothing can load the chat or start a turn: forget the lineage in one commit. */
function commitChatDeletion(
  host: ChatHost,
  chatId: string,
  records: readonly AgentSessionRecord[],
  providerAction: ProviderHistoryAction
): Promise<Commit> {
  const sessionIds = records.map((record) => record.sessionId)
  return inLanes(host, sessionIds, async (): Promise<Commit> => {
    if (sessionIds.some(host.hasSession)) {
      return 'reopened'
    }
    // Read again in the lanes: a send since the first read may have added a provider conversation.
    const current = sessionIds.flatMap((id) => host.deps.store.getRecord(id) ?? [])
    if (ownsOpenDispatch(host, current)) {
      return 'worker'
    }
    const store = host.deps.store
    let providerHistoryUnavailable = false
    const forgotten = await store
      .forgetChat({
        chatId,
        sessionIds,
        conversations: () => {
          const conversations = heldConversations(store, sessionIds)
          if (providerAction === 'keep') {
            return conversations.filter((held) => !heldElsewhere(store, sessionIds, held))
          }
          if (
            !eligibleHistoryActions(current, conversations).includes(providerAction) ||
            !providerHistoryIsExclusive(store, sessionIds, conversations)
          ) {
            providerHistoryUnavailable = true
            return null
          }
          return conversations
        },
        ...(providerAction === 'keep' ? {} : { providerAction })
      })
      .catch((error: unknown) => {
        console.warn('[chat-delete] the chat store refused the delete', error)
        return false
      })
    if (!forgotten) {
      return providerHistoryUnavailable ? 'provider-history-unavailable' : 'refused'
    }
    // Lists, usage-limit stops and phones read the status feed, which would keep the rows.
    host.mutations.removeStatus(
      records.map(({ sessionId, provider }) => ({ sessionId, agent: provider }))
    )
    return 'forgotten'
  })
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
  await runtime.bots
    .update(bot.id, (saved) => withoutBotHome(saved, deleted))
    .catch((error: unknown) => console.warn('[chat-delete] could not forget a deleted Home', error))
}

/** Deletes the chat `sessionId` belongs to, stopping it first when it runs. */
export async function deleteOrcaChat(
  runtime: OrcaRuntimeService,
  sessionId: string,
  providerAction: ProviderHistoryAction = 'keep'
): Promise<OrcaChatDeleteResult> {
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  if (!host || host.deps.store.readOnly) {
    return { outcome: 'refused', reason: 'unavailable' }
  }
  const chat = chatLineage(host, sessionId)
  if (!chat) {
    if (providerAction !== 'keep') {
      const deleted = host.deps.store.deletedChats.providerHistoryForSession(sessionId)
      return deleted?.providerAction === providerAction
        ? finishProviderHistory(runtime, host, deleted, providerAction)
        : { outcome: 'refused', reason: 'provider-history-unavailable' }
    }
    return { outcome: 'refused', reason: 'not-found' }
  }
  // A group room routes its messages to each member's session, so a member's chat isn't one to delete.
  if (chat.records.some((record) => isBotGroupMemberSession(record.sessionId))) {
    return { outcome: 'refused', reason: 'group' }
  }
  const bot = botOfSession(runtime.bots, chat.root)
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
  if (providerAction !== 'keep') {
    const sessionIds = chat.records.map((record) => record.sessionId)
    const conversations = heldConversations(host.deps.store, sessionIds)
    if (
      !providerHistoryIsExclusive(host.deps.store, sessionIds, conversations) ||
      !(
        await availableHistoryOptions(runtime, chat.records, conversations, providerAction)
      ).actions.includes(providerAction)
    ) {
      return { outcome: 'refused', reason: 'provider-history-unavailable' }
    }
  }
  let committed: Commit = 'reopened'
  for (let attempt = 0; attempt < STOP_ATTEMPTS && committed === 'reopened'; attempt++) {
    if (!(await stopChat(runtime, host, chat.records))) {
      return { outcome: 'refused', reason: 'unavailable' }
    }
    committed = await commitChatDeletion(host, chat.root, chat.records, providerAction)
  }
  if (committed !== 'forgotten') {
    const reason =
      committed === 'provider-history-unavailable'
        ? committed
        : committed === 'worker'
          ? 'workers'
          : 'unavailable'
    return { outcome: 'refused', reason }
  }
  for (const record of chat.records) {
    runtime.reconcileStructuredQuestionAttention(record.location, record.sessionId, null)
  }
  // Share one lookup only within synchronous cleanup. Handover can change Run bindings.
  let db: ReturnType<OrcaRuntimeService['getExistingOrchestrationDb']> | undefined
  const cleanup = {
    getExistingOrchestrationDb: () => {
      if (db === undefined) {
        db = runtime.getExistingOrchestrationDb()
      }
      return db
    }
  }
  // What it asked agents on paired computers is withdrawn: no one is left to read the answers.
  withdrawClientAsksOf(
    cleanup,
    chat.records.map((record) => `${ORCA_SESSION_ADDRESS_PREFIX}${record.sessionId}`)
  )
  if (bot) {
    await forgetDeletedHome(runtime, bot, chat.records)
    const currentBot = runtime.bots.list().find((entry) => entry.id === bot.id) ?? bot
    await handOverBotChatToHome(runtime, currentBot, {
      sessionIds: chat.records.map((r) => r.sessionId),
      chatId: chat.root,
      chatTitle,
      reason: 'deleted'
    })
    db = undefined
  }
  for (const record of chat.records) {
    // It never reads for its Runs again: their open worker asks are told now.
    // After a bot handover no Run is bound here, so this only covers an early return.
    retireChatRuns(cleanup, record.sessionId)
    // An agent the terminal host still keeps for it (or its kept output) goes with it.
    dropListedProviderRelay(record.sessionId)
    dropMcpAppModelContext(record.sessionId)
  }
  // Remove Orca-owned per-chat files sequentially in the background to bound filesystem concurrency.
  void (async () => {
    for (const record of chat.records) {
      await forgetHostChatFiles(host, record).catch(() => {})
    }
  })()
  if (bot) {
    for (const record of chat.records) {
      // Mail it never read goes unanswered, and its senders hear so.
      await dropUnreadBotRequests(runtime, bot.id, 'chat-deleted', record.sessionId)
    }
  }
  if (providerAction !== 'keep') {
    const deleted = host.deps.store.deletedChats.providerHistoryForSession(sessionId)
    return deleted
      ? finishProviderHistory(runtime, host, deleted, providerAction)
      : { outcome: 'deleted', providerHistory: 'pending' }
  }
  return { outcome: 'deleted' }
}
