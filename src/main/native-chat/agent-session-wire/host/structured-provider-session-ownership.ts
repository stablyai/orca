import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionOwnerObservation,
  AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionAccountHomesEqual } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { agentForksThroughChat } from '../../../../shared/agent-launch/startup/agent-resume-argv'
import { agentSessionOwnerObservationVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { structuredAgentRuntimeMetadata } from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
  decodeOwnedConversationAccountHome,
  type IndexedOwnedConversation
} from '../../../runtime/agent-session/records/agent-session-owned-conversations-index'
import {
  conversationFamily,
  keysMayMatch,
  recordConversationKey,
  type ConversationKey
} from '../../conversation-adoption/structured-conversation-key'

export type StructuredProviderSessionOwnership = {
  executionHostId?: ExecutionHostId
  wslDistro: string | null
  sessionId: string
  workspaceId: string
  launchDirectory?: string
  /** Captured transcript provider (matches History rows and terminal resume commands). */
  provider: StructuredAgentId
  /** Current chat provider when different from `provider` (used for opener capability and labels). */
  ownerProvider?: StructuredAgentId
  providerSessionId: string
  conversationName?: string
  leaseNeverAcquired: boolean
  ownerObservation: AgentSessionOwnerObservation
  /** `head`: the conversation the chat continues now; `earlier`: one its chain held before. */
  role: 'head' | 'earlier'
  /** Synthesized from displaced ownership rather than the record's active handle chain. */
  displaced?: true
  key: ConversationKey
}

/** A chat-adapter copy launches under the chat's live agent and home, so an earlier conversation captured under others cannot be copied. */
export function ownershipCopyLaunchesElsewhere(
  ownership: Pick<StructuredProviderSessionOwnership, 'displaced' | 'provider' | 'key'>,
  live: Pick<AgentSessionRecord, 'provider' | 'accountHome'> | null | undefined
): boolean {
  const { home } = ownership.key
  return (
    ownership.displaced === true &&
    agentForksThroughChat(ownership.provider) &&
    (ownership.provider !== live?.provider ||
      !(home && agentSessionAccountHomesEqual(home, live.accountHome)))
  )
}

/** Use registration-defined History row IDs for both ownership display and duplicate-adoption checks. */
export function listStructuredProviderSessionOwnership(
  records: readonly AgentSessionConversationView[]
): StructuredProviderSessionOwnership[] {
  return records.flatMap((record) => {
    const history = structuredAgentRuntimeMetadata(record.provider)?.sessionHistory
    const head = record.providerHandleChain.at(-1)
    const headKey = head ? recordConversationKey(record, head) : null
    return history && headKey
      ? record.providerHandleChain.flatMap((link) => {
          const key = recordConversationKey(record, link)
          return key
            ? [
                {
                  ...viewOwnership(record),
                  provider: record.provider,
                  providerSessionId: history.rowSessionId(link),
                  // A repeat resume link of the head's id is the head too.
                  role: keysMayMatch(key, headKey) ? ('head' as const) : ('earlier' as const),
                  key
                }
              ]
            : []
        })
      : []
  })
}

function viewOwnership(view: AgentSessionConversationView) {
  return {
    executionHostId: view.location.executionHostId,
    sessionId: view.sessionId,
    wslDistro: view.location.wslDistro,
    workspaceId: view.location.workspaceId,
    ...(view.launchDirectory ? { launchDirectory: view.launchDirectory } : {}),
    conversationName: view.conversationName,
    leaseNeverAcquired: view.leaseNeverAcquired,
    ownerObservation: view.ownerObservation
  }
}

/** An earlier conversation of a surviving chat, even when its active handle chain is empty. */
function displacedConversationOwnership(
  view: AgentSessionConversationView,
  entry: IndexedOwnedConversation
): StructuredProviderSessionOwnership | null {
  const definition = structuredAgentRuntimeMetadata(entry.provider)?.definition
  return definition
    ? {
        ...viewOwnership(view),
        provider: entry.provider,
        ownerProvider: view.provider,
        providerSessionId: entry.providerSessionId,
        role: 'earlier',
        displaced: true,
        key: {
          family: conversationFamily(entry.provider),
          id: entry.providerSessionId,
          home: decodeOwnedConversationAccountHome(entry, definition)
        }
      }
    : null
}

type DisplacedOwnershipStore = {
  getConversation: (id: string) => AgentSessionConversationView | null
  deletedChats?: { hasSession: (id: string) => boolean }
  listOwnedConversationsForSession?: (sessionId: string) => readonly IndexedOwnedConversation[]
}

export function displacedForEntry(
  store: Pick<DisplacedOwnershipStore, 'getConversation' | 'deletedChats'>,
  entry: IndexedOwnedConversation
): StructuredProviderSessionOwnership | null {
  const view = store.deletedChats?.hasSession(entry.sessionId)
    ? null
    : store.getConversation(entry.sessionId)
  return view ? displacedConversationOwnership(view, entry) : null
}

const ownershipId = (o: { sessionId: string; provider: string; providerSessionId: string }) =>
  `${o.sessionId}\0${o.provider}\0${o.providerSessionId}`

/** Live ownership plus index-matched entries the live chains do not already name. */
export function withDisplacedEntries(
  store: Pick<DisplacedOwnershipStore, 'getConversation' | 'deletedChats'>,
  live: StructuredProviderSessionOwnership[],
  entries: readonly IndexedOwnedConversation[]
): StructuredProviderSessionOwnership[] {
  const liveIds = entries.length > 0 ? new Set(live.map(ownershipId)) : null
  const displaced = entries.flatMap((entry) =>
    liveIds?.has(ownershipId(entry)) ? [] : (displacedForEntry(store, entry) ?? [])
  )
  return displaced.length > 0 ? [...live, ...displaced] : live
}

/** Live chains plus each surviving owner's earlier entries that pass `keep` before any decode. */
export function listOwnershipWithDisplaced(
  store: DisplacedOwnershipStore,
  views: readonly AgentSessionConversationView[],
  keep: (entry: IndexedOwnedConversation, view: AgentSessionConversationView) => boolean
): StructuredProviderSessionOwnership[] {
  const entries = views.flatMap((view) =>
    (store.listOwnedConversationsForSession?.(view.sessionId) ?? []).filter((entry) =>
      keep(entry, view)
    )
  )
  return withDisplacedEntries(store, listStructuredProviderSessionOwnership(views), entries)
}

/** A writer is ruled out only by a never-acquired lease or a proven exit. */
export function agentSessionLeasePossiblyWriting(
  holding: StructuredProviderSessionOwnership
): boolean {
  return (
    !holding.leaseNeverAcquired &&
    agentSessionOwnerObservationVerdict(holding.ownerObservation) !== 'exited'
  )
}

/** Agents whose chats let a terminal resume the same conversation once the chat stopped writing. */
export function sameIdTerminalResumeEnabled(_provider: StructuredAgentId): boolean {
  return false
}

/** Whether a terminal resume of this link's conversation is refused. */
export function terminalResumeBlocked(holding: StructuredProviderSessionOwnership): boolean {
  return (
    !sameIdTerminalResumeEnabled(holding.provider) ||
    (holding.role === 'head' && agentSessionLeasePossiblyWriting(holding))
  )
}
