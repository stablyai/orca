import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionPastConversation } from '../../../../shared/agent-session/lifecycle/records/agent-session-record-stored-form'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

const pairKey = (provider: string, nativeId: string): string => `${provider}\0${nativeId}`

/** Record-commit rule: any conversation leaving the active chain joins `pastConversations`. */
export function retainAgentSessionPastConversations(
  before: AgentSessionRecord | undefined,
  after: AgentSessionRecord
): AgentSessionRecord {
  const prev = before?.providerHandleChain
  const curr = after.providerHandleChain
  if (!prev || before === after || prev === curr || prev.length === 0) {
    return after
  }
  const left = leftActiveConversations(prev, curr)
  if (left.length === 0) {
    return after
  }
  const existing = after.pastConversations
  const seen = new Set(existing?.map(({ provider, nativeId }) => pairKey(provider, nativeId)))
  let added: AgentSessionPastConversation[] | null = null
  for (const entry of left) {
    const key = pairKey(entry.provider, entry.nativeId)
    if (!seen.has(key)) {
      seen.add(key)
      added ??= existing ? [...existing] : []
      added.push(entry)
    }
  }
  return added ? { ...after, pastConversations: added } : after
}

function leftActiveConversations(
  before: readonly AgentSessionProviderHandleLink[],
  after: readonly AgentSessionProviderHandleLink[]
): AgentSessionPastConversation[] {
  if (
    after.length >= before.length &&
    before.every(
      (p, i) =>
        p === after[i] ||
        (p.handle.agent === after[i]!.handle.agent &&
          p.handle.nativeId === after[i]!.handle.nativeId)
    )
  ) {
    return []
  }
  const active = new Set(after.map(({ handle }) => pairKey(handle.agent, handle.nativeId)))
  return before
    .filter(({ handle }) => !active.has(pairKey(handle.agent, handle.nativeId)))
    .map(({ handle }) => ({ provider: handle.agent, nativeId: handle.nativeId }))
}

export function sameAgentSessionPastConversations(
  before: readonly AgentSessionPastConversation[] | undefined,
  after: readonly AgentSessionPastConversation[] | undefined
): boolean {
  return (
    before === after ||
    (!!before &&
      !!after &&
      before.length === after.length &&
      before.every(
        (e, i) => e.provider === after[i]!.provider && e.nativeId === after[i]!.nativeId
      ))
  )
}
