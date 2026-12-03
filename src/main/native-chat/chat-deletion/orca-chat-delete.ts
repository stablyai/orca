// The user's Delete chat: stop the chat, then one locked store commit forgets every session of its
// /clear lineage and writes its tombstone. From then on nothing opens, sends to, lists or adopts it;
// its journal rows page out in the background. An opted-in provider history action uses the tombstone.
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import type {
  OrcaChatDeleteOptions,
  OrcaChatDeleteResult,
  ProviderHistoryAction,
  ProviderHistoryChange
} from '../../../shared/agent-session/chat-deletion/orca-chat-delete'
import {
  applyDeletedChatProviderHistory,
  availableHistoryActions,
  chatConversations,
  eligibleHistoryActions,
  historyIsExclusive
} from './chat-provider-history'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { dropUnreadBotRequests } from '../../runtime/rpc/methods/orchestration/messaging/bot-request-outcome'
import { closeStructuredAgentSessionChild } from '../../runtime/agent-session/lifecycle/structured-agent-session-close'
import { botOfSession } from '../../bots/bot-session-tabs'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { DeletedChat } from './deleted-chats'
import { getStructuredAgentSessionHost } from '../agent-session-wire/host/structured-agent-session-registry'
import { withdrawClientAsksOf } from '../../runtime/orchestration/federation/client-asks/client-ask-queue'
import { ORCA_SESSION_ADDRESS_PREFIX } from '../../../shared/agent-session/identity/orca-session-address-prefix'
import { retireChatRuns } from '../../runtime/orchestration/db/runs/retired-coordinator-runs'
import {
  dropListedProviderRelay,
  keptProviderRelay,
  stopListedDedicatedProviderRelay
} from '../../provider-relay/app-provider-relays'
import { providerRelayPlacedRun } from '../../provider-relay/provider-relay-placed-records'
import { codexPooledRunFromRecord } from '../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import { sharedCodexServerPool } from '../../codex/app-server/shared-servers/codex-shared-server-pool'
import { holdClosedStructuredAgentSessionSends } from '../agent-session-wire/delivery/structured-agent-session-queued-pause'
import { unsettledQueuedMessages } from '../agent-session-wire/delivery/structured-agent-session-queued-stop'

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
  const conversations = chatConversations(chat.records)
  const sessionIds = chat.records.map((record) => record.sessionId)
  return {
    actions: historyIsExclusive(host.deps.store.listRecords(), sessionIds, conversations)
      ? await availableHistoryActions(runtime, chat.records, conversations)
      : []
  }
}

async function finishProviderHistory(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  chat: DeletedChat,
  action: ProviderHistoryChange
): Promise<OrcaChatDeleteResult> {
  const complete = await applyDeletedChatProviderHistory(runtime, chat, action, () =>
    historyIsExclusive(host.deps.store.listRecords(), chat.sessionIds, chat.conversations)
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
    const conversations = chatConversations(current)
    if (
      providerAction !== 'keep' &&
      (!eligibleHistoryActions(current, conversations).includes(providerAction) ||
        !historyIsExclusive(host.deps.store.listRecords(), sessionIds, conversations))
    ) {
      return 'provider-history-unavailable'
    }
    const forgotten = await host.deps.store
      .forgetChat({
        chatId,
        sessionIds,
        conversations,
        ...(providerAction === 'keep' ? {} : { providerAction })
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

function codexRootThreadIds(record: AgentSessionRecord): string[] {
  return [
    ...new Set(
      record.providerHandleChain.map((link) => link.handle.nativeId).filter((id) => id.length > 0)
    )
  ]
}

/** Purges queued follow-ups before stopping the provider so stopping a turn cannot dispatch them. */
function dropQueuedFollowUpsForDelete(host: ChatHost, sessionId: string): Promise<void> {
  return host.serialize(sessionId, async () => {
    if (!host.hasSession(sessionId)) {
      return
    }
    const { journal } = await host.conversation(sessionId)
    await holdClosedStructuredAgentSessionSends(host.deps, sessionId, journal, { mark: 'always' })
    const queued = await unsettledQueuedMessages(journal)
    if (queued.length > 0) {
      await journal.queuedMessages.withdraw(
        queued.map((row) => row.messageId),
        undefined,
        true
      )
    }
  })
}

/** Stops each session of the chat, dropping queued follow-ups first and covering unopened kept Codex runs. */
async function stopChat(
  runtime: OrcaRuntimeService,
  host: ChatHost,
  records: readonly AgentSessionRecord[]
): Promise<boolean> {
  for (const { sessionId } of records) {
    if (host.hasSession(sessionId)) {
      await dropQueuedFollowUpsForDelete(host, sessionId)
    }
  }
  for (const record of records) {
    const { sessionId } = record
    if (host.hasSession(sessionId) || host.isSessionTabVisible(sessionId)) {
      if (record.provider === 'codex') {
        const rootThreadIds = codexRootThreadIds(host.deps.store.getRecord(sessionId) ?? record)
        await host.serialize(sessionId, async () => {
          await host.deps.adapter.prepareChatDelete?.(sessionId, rootThreadIds)
        })
      }
      const closed = await closeStructuredAgentSessionChild(sessionId, { runtime })
      if (!closed.stopped) {
        console.warn('[chat-delete] could not stop the chat', closed.reason)
        return false
      }
    }
    if (record.provider === 'codex') {
      const current = host.deps.store.getRecord(sessionId) ?? record
      const pooledRun = codexPooledRunFromRecord(current)
      if (pooledRun) {
        const stopped = await sharedCodexServerPool().stopKeptChat({
          sessionId,
          run: pooledRun,
          rootThreadIds: codexRootThreadIds(current)
        })
        if (!stopped) {
          console.warn('[chat-delete] could not stop kept Codex chat on shared server', sessionId)
          return false
        }
      } else if (providerRelayPlacedRun(current) || keptProviderRelay(sessionId)) {
        const stopped = await stopListedDedicatedProviderRelay(sessionId)
        if (!stopped) {
          console.warn('[chat-delete] could not stop kept dedicated Codex chat', sessionId)
          return false
        }
      }
    }
  }
  return true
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
      const deleted = host.deps.store.findDeletedChatProviderHistory(sessionId)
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
  // Before any stop, so a refused delete never interrupts a worker's turn.
  if (ownsOpenDispatch(host, chat.records)) {
    return { outcome: 'refused', reason: 'workers' }
  }
  if (providerAction !== 'keep') {
    const conversations = chatConversations(chat.records)
    if (
      !historyIsExclusive(
        host.deps.store.listRecords(),
        chat.records.map((record) => record.sessionId),
        conversations
      ) ||
      !(await availableHistoryActions(runtime, chat.records, conversations)).includes(
        providerAction
      )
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
  // What it asked agents on paired computers is withdrawn: no one is left to read the answers.
  withdrawClientAsksOf(
    runtime,
    chat.records.map((record) => `${ORCA_SESSION_ADDRESS_PREFIX}${record.sessionId}`)
  )
  for (const record of chat.records) {
    // It never reads for its Runs again: their open worker asks are told now.
    retireChatRuns(runtime, record.sessionId)
    // An agent the terminal host still keeps for it (or its kept output) goes with it.
    dropListedProviderRelay(record.sessionId)
  }
  if (bot) {
    for (const record of chat.records) {
      // Mail it never read goes unanswered, and its senders hear so.
      await dropUnreadBotRequests(runtime, bot.id, 'chat-deleted', record.sessionId)
    }
  }
  if (providerAction !== 'keep') {
    const deleted = host.deps.store.findDeletedChatProviderHistory(sessionId)
    return deleted
      ? finishProviderHistory(runtime, host, deleted, providerAction)
      : { outcome: 'deleted', providerHistory: 'pending' }
  }
  return { outcome: 'deleted' }
}
