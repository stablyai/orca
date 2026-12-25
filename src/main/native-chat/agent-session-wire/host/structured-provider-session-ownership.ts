import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionOwnerObservation,
  AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionOwnerObservationVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { structuredAgentRuntimeMetadata } from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { AgentSessionConversationKeys } from '../../../runtime/agent-session/records/agent-session-conversation-key-index'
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
  provider: StructuredAgentId
  /** The agent the chat runs now; only on a `past` conversation. */
  chatAgent?: StructuredAgentId
  providerSessionId: string
  conversationName?: string
  leaseNeverAcquired: boolean
  ownerObservation: AgentSessionOwnerObservation
  /** `head`: the conversation the chat continues now; `earlier`: one its chain held before; `past`: one that left its chain. */
  role: 'head' | 'earlier' | 'past'
  key: ConversationKey
}

/** The best of several owners: active beats past, and the head beats an earlier link; ties keep listing order. */
export function bestOwnership(
  owned: readonly StructuredProviderSessionOwnership[]
): StructuredProviderSessionOwnership | null {
  const inRole = (role: string) => owned.find((ownership) => ownership.role === role)
  return inRole('head') ?? inRole('earlier') ?? owned[0] ?? null
}

const chatFacts = (record: AgentSessionConversationView) => ({
  executionHostId: record.location.executionHostId,
  sessionId: record.sessionId,
  wslDistro: record.location.wslDistro,
  workspaceId: record.location.workspaceId,
  ...(record.launchDirectory ? { launchDirectory: record.launchDirectory } : {}),
  conversationName: record.conversationName,
  leaseNeverAcquired: record.leaseNeverAcquired,
  ownerObservation: record.ownerObservation
})

/** Every active link. Registration-defined History row IDs serve both ownership display and duplicate-adoption checks. */
export function listStructuredProviderSessionOwnership(
  records: readonly AgentSessionConversationView[]
): (StructuredProviderSessionOwnership & { role: 'head' | 'earlier' })[] {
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
                  ...chatFacts(record),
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

/** One past conversation the index says this chat holds. */
export const pastOwnership = (
  record: AgentSessionConversationView,
  provider: StructuredAgentId,
  providerSessionId: string
): StructuredProviderSessionOwnership => ({
  ...chatFacts(record),
  provider,
  chatAgent: record.provider,
  providerSessionId,
  role: 'past',
  key: { family: conversationFamily(provider), id: providerSessionId, home: null }
})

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

export const ownershipKey = (ownership: { provider: string; providerSessionId: string }): string =>
  `${ownership.provider}\0${ownership.providerSessionId}`

/** A conversation as Session History rows it. */
export const historyConversation = (
  provider: StructuredAgentId,
  { nativeId }: { nativeId: string }
) => ({
  provider,
  providerSessionId:
    structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowSessionId({
      handle: { nativeId }
    }) ?? nativeId
})

type HeldConversations = Parameters<AgentSessionConversationKeys>[0]

const activeConversations = ({ provider, providerHandleChain }: HeldConversations) =>
  providerHandleChain.map(({ handle }) => historyConversation(provider, handle))

/** Every conversation a chat holds, active then past. */
export const chatConversations = (chat: HeldConversations) => [
  ...activeConversations(chat),
  ...(chat.pastConversations ?? []).map((past) => historyConversation(past.provider, past))
]

/** Active links only, in any case, for terminal resume command checks. */
export const activeOwnershipKeys: AgentSessionConversationKeys = (chat) =>
  activeConversations(chat).map((held) => ownershipKey(held).toLowerCase())

/** Active and past conversations in exact case, for History, Resume and Delete chat. */
export const historyOwnershipKeys: AgentSessionConversationKeys = (chat) =>
  chatConversations(chat).map(ownershipKey)
