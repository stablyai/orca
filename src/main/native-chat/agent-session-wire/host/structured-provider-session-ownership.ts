import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionOwnerObservation,
  AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  decodePersistedAgentSessionProviderHandleChain,
  type AgentSessionProviderHandleLink,
  type StructuredAgentId
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionOwnerObservationVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { structuredAgentRuntimeMetadata } from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import {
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
  providerSessionId: string
  conversationName?: string
  leaseNeverAcquired: boolean
  ownerObservation: AgentSessionOwnerObservation
  /** `head`: the conversation the chat continues now; `earlier`: one its chain held before. */
  role: 'head' | 'earlier'
  priorProviderSwitch?: true
  key: ConversationKey
}

function ownershipForChain(
  record: AgentSessionConversationView,
  provider: StructuredAgentId,
  accountHome: AgentSessionRecord['accountHome'],
  chain: readonly AgentSessionProviderHandleLink[],
  headKey: ConversationKey | null,
  earlier: boolean
): StructuredProviderSessionOwnership[] {
  const history = structuredAgentRuntimeMetadata(provider)?.sessionHistory
  return history
    ? chain.flatMap((link) => {
        const key = recordConversationKey({ provider, accountHome }, link)
        return key
          ? [
              {
                executionHostId: record.location.executionHostId,
                sessionId: record.sessionId,
                wslDistro: record.location.wslDistro,
                workspaceId: record.location.workspaceId,
                ...(record.launchDirectory ? { launchDirectory: record.launchDirectory } : {}),
                provider,
                providerSessionId: history.rowSessionId(link),
                conversationName: record.conversationName,
                leaseNeverAcquired: record.leaseNeverAcquired,
                ownerObservation: record.ownerObservation,
                // A repeat resume link of the head's id is the head too.
                role:
                  !earlier && headKey && keysMayMatch(key, headKey)
                    ? ('head' as const)
                    : ('earlier' as const),
                ...(earlier ? { priorProviderSwitch: true as const } : {}),
                key
              }
            ]
          : []
      })
    : []
}

/** Use registration-defined History row IDs for both ownership display and duplicate-adoption checks. */
export function listStructuredProviderSessionOwnership(
  records: readonly AgentSessionConversationView[]
): StructuredProviderSessionOwnership[] {
  return records.flatMap((record) => {
    const head = record.providerHandleChain.at(-1)
    const headKey = head ? recordConversationKey(record, head) : null
    const current = ownershipForChain(
      record,
      record.provider,
      record.accountHome,
      record.providerHandleChain,
      headKey,
      false
    )
    const earlier = (record.earlierProviderHandleChains ?? []).flatMap((entry) => {
      const chain = decodePersistedAgentSessionProviderHandleChain(entry.handleChain)
      return chain
        ? ownershipForChain(record, entry.provider, entry.accountHome, chain, headKey, true)
        : []
    })
    return [...current, ...earlier]
  })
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
