// Pure displaced-ownership row shapes shared by the SQLite writer and the host index.

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { decodePersistedAgentSessionProviderHandleChain } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isProviderHandoffBoundaryIntact } from './agent-session-record-provider-switch'

export type StoredOwnedConversationRow = {
  provider: string
  nativeId: string
  sessionId: string
  accountHomeJson: string | null
}

export const ownedConversationKey = (provider: string, nativeId: string): string =>
  `${provider}\0${nativeId}`

/** Still-valid previousHandleChain identities from an already loaded reversible handoff. */
export function intactHandoffOwnedRows(record: AgentSessionRecord): StoredOwnedConversationRow[] {
  const handoff = record.providerHandoff
  const chain =
    handoff?.previousHandleChain && isProviderHandoffBoundaryIntact(record)
      ? decodePersistedAgentSessionProviderHandleChain(handoff.previousHandleChain)
      : null
  const accountHomeJson = handoff?.previousAccountHome
    ? JSON.stringify(handoff.previousAccountHome)
    : null
  return (chain ?? []).map(({ handle }) => ({
    provider: handle.agent,
    nativeId: handle.nativeId,
    sessionId: record.sessionId,
    accountHomeJson
  }))
}
