import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type {
  AgentSessionOwnerObservation,
  AgentSessionConversationView
} from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type {
  AgentSessionProviderHandleLink,
  StructuredAgentId
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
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
  /** A past conversation's chat as it is now: its agent and its last turn. */
  chatNow?: { provider: StructuredAgentId; lastTurnAt?: number }
  providerSessionId: string
  conversationName?: string
  leaseNeverAcquired: boolean
  ownerObservation: AgentSessionOwnerObservation
  /** `head`: active continuation; `earlier`: earlier link in active chain; `past`: left active chain. */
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

/** Every conversation a chat holds, as Session History rows it: active links, then past ones without a link. */
export function chatConversations(
  { provider, providerHandleChain, pastConversations }: Parameters<AgentSessionConversationKeys>[0],
  includePast: boolean
): {
  provider: StructuredAgentId
  providerSessionId: string
  link?: AgentSessionProviderHandleLink
}[] {
  return [
    ...providerHandleChain.map((link) => ({ provider, nativeId: link.handle.nativeId, link })),
    ...((includePast && pastConversations) || [])
  ].map(({ nativeId, ...held }) => ({
    ...held,
    providerSessionId:
      structuredAgentRuntimeMetadata(held.provider)?.sessionHistory.rowSessionId({
        handle: { nativeId }
      }) ?? nativeId
  }))
}

/** Use registration-defined History row IDs for both ownership display and duplicate-adoption checks. */
export function listStructuredProviderSessionOwnership(
  records: readonly AgentSessionConversationView[],
  options?: { includePast?: boolean }
): StructuredProviderSessionOwnership[] {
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
    const head = record.providerHandleChain.at(-1)
    const headKey = head ? recordConversationKey(record, head) : null
    return chatConversations(record, options?.includePast === true).flatMap(
      ({ link, ...conversation }): StructuredProviderSessionOwnership[] => {
        if (!link) {
          const { provider, providerSessionId: id } = conversation
          const chatNow = { provider: record.provider, lastTurnAt: record.lastTurn?.at }
          const key = { family: conversationFamily(provider), id, home: null }
          return structuredAgentRuntimeMetadata(provider)
            ? [{ ...base, ...conversation, chatNow, role: 'past', key }]
            : []
        }
        const key = recordConversationKey(record, link)
        // A repeat resume link of the head's id is the head too.
        const role = key && headKey && keysMayMatch(key, headKey) ? 'head' : 'earlier'
        return key ? [{ ...base, ...conversation, role, key }] : []
      }
    )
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
export const activeOwnershipKeys: AgentSessionConversationKeys = (chat) =>
  chatConversations(chat, false).map((held) => ownershipKey(held).toLowerCase())

/** Active and past links, for History listing, search and Delete chat. */
export const historyOwnershipKeys: AgentSessionConversationKeys = (chat) =>
  chatConversations(chat, true).map((held) => ownershipKey(held).toLowerCase())
