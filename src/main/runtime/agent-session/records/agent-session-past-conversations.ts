import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionPastConversation } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'

const keyOf = ({ provider, nativeId }: AgentSessionPastConversation) => `${provider}\0${nativeId}`

export function addAgentSessionPastConversations(
  record: AgentSessionRecord,
  added: readonly AgentSessionPastConversation[]
): AgentSessionRecord {
  const known = record.pastConversations ?? []
  const held = new Set(known.map(keyOf))
  const fresh = added.filter((pair) => !held.has(keyOf(pair)) && held.add(keyOf(pair)))
  return fresh.length === 0 ? record : { ...record, pastConversations: [...known, ...fresh] }
}

/** Record-commit rule: any conversation leaving the active chain joins the chat's past ones. */
export function retainAgentSessionPastConversations(
  before: AgentSessionRecord | undefined,
  after: AgentSessionRecord
): AgentSessionRecord {
  if (!before || before.providerHandleChain === after.providerHandleChain) {
    return after
  }
  const conversations = ({ providerHandleChain }: AgentSessionRecord) =>
    providerHandleChain.map(({ handle }) => ({ provider: handle.agent, nativeId: handle.nativeId }))
  const held = new Set(conversations(after).map(keyOf))
  return addAgentSessionPastConversations(
    after,
    conversations(before).filter((pair) => !held.has(keyOf(pair)))
  )
}
