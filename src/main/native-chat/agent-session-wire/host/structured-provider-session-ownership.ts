import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionOwnerObservation,
  AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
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
                  executionHostId: record.location.executionHostId,
                  sessionId: record.sessionId,
                  wslDistro: record.location.wslDistro,
                  workspaceId: record.location.workspaceId,
                  ...(record.launchDirectory ? { launchDirectory: record.launchDirectory } : {}),
                  provider: record.provider,
                  providerSessionId: history.rowSessionId(link),
                  conversationName: record.conversationName,
                  leaseNeverAcquired: record.leaseNeverAcquired,
                  ownerObservation: record.ownerObservation,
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

/** Synthesize earlier ownership for a surviving chat even when its active handle chain is empty. */
export function displacedConversationOwnership(
  view: AgentSessionConversationView,
  entry: IndexedOwnedConversation
): StructuredProviderSessionOwnership | null {
  const metadata = structuredAgentRuntimeMetadata(entry.provider)
  if (!metadata) {
    return null
  }
  return {
    executionHostId: view.location.executionHostId,
    sessionId: view.sessionId,
    wslDistro: view.location.wslDistro,
    workspaceId: view.location.workspaceId,
    ...(view.launchDirectory ? { launchDirectory: view.launchDirectory } : {}),
    provider: entry.provider,
    ownerProvider: view.provider,
    providerSessionId: entry.providerSessionId,
    conversationName: view.conversationName,
    leaseNeverAcquired: view.leaseNeverAcquired,
    ownerObservation: view.ownerObservation,
    role: 'earlier',
    displaced: true,
    key: {
      family: conversationFamily(entry.provider),
      id: entry.providerSessionId,
      home: decodeOwnedConversationAccountHome(entry, metadata.definition)
    }
  }
}

export type DisplacedOwnershipStore = {
  getConversation: (id: string) => AgentSessionConversationView | null
  deletedChats?: { hasSession: (id: string) => boolean }
  listOwnedConversationsForSession?: (sessionId: string) => readonly IndexedOwnedConversation[]
}

export function displacedForEntry(
  store: Pick<DisplacedOwnershipStore, 'getConversation' | 'deletedChats'>,
  entry: IndexedOwnedConversation
): StructuredProviderSessionOwnership | null {
  if (store.deletedChats?.hasSession(entry.sessionId)) {
    return null
  }
  const view = store.getConversation(entry.sessionId)
  return view ? displacedConversationOwnership(view, entry) : null
}

/** Live chain ownership plus displaced earlier entries per surviving owner (never walks forgotten rows). */
export function listOwnershipWithDisplaced(
  store: Pick<DisplacedOwnershipStore, 'listOwnedConversationsForSession' | 'deletedChats'>,
  views: readonly AgentSessionConversationView[]
): StructuredProviderSessionOwnership[] {
  const live = listStructuredProviderSessionOwnership(views)
  let liveKeys: Set<string> | null = null
  const displaced: StructuredProviderSessionOwnership[] = []
  for (const view of views) {
    const entries = store.deletedChats?.hasSession(view.sessionId)
      ? undefined
      : store.listOwnedConversationsForSession?.(view.sessionId)
    if (!entries?.length) {
      continue
    }
    liveKeys ??= new Set(live.map((o) => `${o.sessionId}\0${o.provider}\0${o.providerSessionId}`))
    for (const entry of entries) {
      if (liveKeys.has(`${view.sessionId}\0${entry.provider}\0${entry.providerSessionId}`)) {
        continue
      }
      const ownership = displacedConversationOwnership(view, entry)
      if (ownership) {
        displaced.push(ownership)
      }
    }
  }
  return displaced.length > 0 ? [...live, ...displaced] : live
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
