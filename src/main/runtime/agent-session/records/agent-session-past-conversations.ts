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
  const active = new Set(conversations(after).map(keyOf))
  const left = conversations(before).filter((held) => !active.has(keyOf(held)))
  if (left.length === 0) {
    return after
  }
  const known = after.pastConversations ?? []
  const past = new Map([...known, ...left].map((held) => [keyOf(held), held]))
  return past.size === known.length ? after : { ...after, pastConversations: [...past.values()] }
}
