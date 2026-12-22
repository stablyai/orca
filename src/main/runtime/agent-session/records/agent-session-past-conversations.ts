import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionPastConversation } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'

const keyOf = ({ provider, nativeId }: AgentSessionPastConversation) => `${provider}\0${nativeId}`

/** Record-commit rule: any conversation leaving the active chain joins `pastConversations`. */
export function retainAgentSessionPastConversations(
  before: AgentSessionRecord | undefined,
  after: AgentSessionRecord
): AgentSessionRecord {
  if (!before || before.providerHandleChain === after.providerHandleChain) {
    return after
  }
  const conversations = ({ providerHandleChain }: AgentSessionRecord) =>
    providerHandleChain.map(({ handle }) => ({ provider: handle.agent, nativeId: handle.nativeId }))
  const known = after.pastConversations ?? []
  const held = new Set(conversations(after).map(keyOf))
  const left = conversations(before).filter((pair) => !held.has(keyOf(pair)))
  if (left.length === 0) {
    return after
  }
  // Append only: the store cache takes an equal length to mean the same list.
  known.forEach((pair) => held.add(keyOf(pair)))
  const added = left.filter((pair) => !held.has(keyOf(pair)) && held.add(keyOf(pair)))
  return added.length === 0 ? after : { ...after, pastConversations: [...known, ...added] }
}
