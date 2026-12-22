import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionOwnerObservation,
  AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionOwnerObservationVerdict } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import {
  STRUCTURED_AGENT_RUNTIME_METADATA,
  structuredAgentRuntimeMetadata
} from '../../../runtime/agent-session/installation/structured-agent-runtime-metadata'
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
  /** The chat's current provider when a past conversation belonged to an earlier run. */
  ownerProvider?: StructuredAgentId
  providerSessionId: string
  conversationName?: string
  leaseNeverAcquired: boolean
  ownerObservation: AgentSessionOwnerObservation
  /** `head`: active continuation; `earlier`: earlier link in active chain; `past`: left active chain. */
  role: 'head' | 'earlier' | 'past'
  key: ConversationKey
}

/** Active ownership always outranks past ownership; head outranks earlier active links. */
export function ownershipRoleRank(role: StructuredProviderSessionOwnership['role']): number {
  return role === 'head' ? 2 : role === 'earlier' ? 1 : 0
}

/** Use registration-defined History row IDs for both ownership display and duplicate-adoption checks. */
export function listStructuredProviderSessionOwnership(
  records: readonly AgentSessionConversationView[],
  options?: { includePast?: boolean }
): StructuredProviderSessionOwnership[] {
  const includePast = options?.includePast === true
  return records.flatMap((record) => {
    const base = {
      executionHostId: record.location.executionHostId,
      sessionId: record.sessionId,
      wslDistro: record.location.wslDistro,
      workspaceId: record.location.workspaceId,
      ...(record.launchDirectory ? { launchDirectory: record.launchDirectory } : {}),
      conversationName: record.conversationName,
      leaseNeverAcquired: record.leaseNeverAcquired,
      ownerObservation: record.ownerObservation
    }
    const history = structuredAgentRuntimeMetadata(record.provider)?.sessionHistory
    const head = record.providerHandleChain.at(-1)
    const headKey = head ? recordConversationKey(record, head) : null
    const active =
      history && headKey
        ? record.providerHandleChain.flatMap((link) => {
            const key = recordConversationKey(record, link)
            return key
              ? [
                  {
                    ...base,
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
    if (!includePast || !record.pastConversations?.length) {
      return active
    }
    return [
      ...active,
      ...record.pastConversations.flatMap(({ provider, nativeId }) => {
        const pastHistory = structuredAgentRuntimeMetadata(provider)?.sessionHistory
        if (!pastHistory) {
          return []
        }
        const providerSessionId = pastHistory.rowSessionId({ handle: { nativeId } })
        return [
          {
            ...base,
            provider,
            ownerProvider: record.provider,
            providerSessionId,
            role: 'past' as const,
            key: { family: conversationFamily(provider), id: providerSessionId, home: null }
          }
        ]
      })
    ]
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

export const ownershipKey = (ownership: { provider: string; providerSessionId: string }): string =>
  `${ownership.provider}\0${ownership.providerSessionId}`

/** Active links only, for terminal resume command checks. */
export const activeOwnershipKeys: AgentSessionConversationKeys = ({
  provider,
  providerHandleChain
}) => {
  const history = structuredAgentRuntimeMetadata(provider)?.sessionHistory
  return history
    ? providerHandleChain.map((link) =>
        ownershipKey({ provider, providerSessionId: history.rowSessionId(link) }).toLowerCase()
      )
    : []
}

/** Active and past links, for History listing, search and Delete chat. */
export const historyOwnershipKeys: AgentSessionConversationKeys = (inputs) => {
  const keys = activeOwnershipKeys(inputs)
  if (!inputs.pastConversations?.length) {
    return keys
  }
  return [
    ...keys,
    ...inputs.pastConversations.flatMap(({ provider, nativeId }) => {
      const history = structuredAgentRuntimeMetadata(provider)?.sessionHistory
      return history
        ? [
            ownershipKey({
              provider,
              providerSessionId: history.rowSessionId({ handle: { nativeId } })
            }).toLowerCase()
          ]
        : []
    })
  ]
}

const PROVIDERS_BY_ROW_AGENT = new Map<string, StructuredAgentId[]>()
for (const { definition, sessionHistory } of STRUCTURED_AGENT_RUNTIME_METADATA) {
  for (const rowAgent of sessionHistory.rowAgents) {
    PROVIDERS_BY_ROW_AGENT.set(rowAgent, [
      ...(PROVIDERS_BY_ROW_AGENT.get(rowAgent) ?? []),
      definition.agent
    ])
  }
}

/** True when any chat outside `excludingIds` still holds `(provider, providerSessionId)` active or past. */
export function survivingChatHoldsConversation(
  store: {
    conversationIdsKeyedBy: (keys: AgentSessionConversationKeys, key: string) => string[]
    getConversation: (id: string) => AgentSessionConversationView | null
  },
  provider: string,
  providerSessionId: string,
  excludingIds: ReadonlySet<string>
): boolean {
  const rowAgents = structuredAgentRuntimeMetadata(provider)?.sessionHistory.rowAgents ?? []
  const candidates = new Set<string>([
    provider,
    ...rowAgents.flatMap((agent) => PROVIDERS_BY_ROW_AGENT.get(agent) ?? [])
  ])
  for (const candidate of candidates) {
    const key = ownershipKey({ provider: candidate, providerSessionId }).toLowerCase()
    for (const otherId of store.conversationIdsKeyedBy(historyOwnershipKeys, key)) {
      if (excludingIds.has(otherId)) {
        continue
      }
      const other = store.getConversation(otherId)
      if (
        other &&
        listStructuredProviderSessionOwnership([other], { includePast: true }).some(
          (o) => o.provider === candidate && o.providerSessionId === providerSessionId
        )
      ) {
        return true
      }
    }
  }
  return false
}
