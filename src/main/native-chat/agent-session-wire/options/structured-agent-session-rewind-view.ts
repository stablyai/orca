import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRewindSupport } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'

export function structuredAgentSessionRewindView(
  adapter: Pick<StructuredAgentSessionAdapter, 'rewindSupport'>,
  sessionId: string,
  agent: string,
  record: Pick<AgentSessionRecord, 'rewind' | 'providerHandleChain'> | null | undefined
): AgentSessionRewindSupport {
  const phase = record?.rewind?.phase
  const unsupported = { supported: false, reason: 'unsupported' } as const
  const rewind =
    phase === 'prepared' || phase === 'provider-succeeded'
      ? ({ supported: false, reason: 'outcome-unknown' } as const)
      : (adapter.rewindSupport?.(sessionId, agent) ?? unsupported)
  const nativeId =
    record && agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId
  return rewind.supported && agent === 'mistral-vibe'
    ? nativeId
      ? { ...rewind, vibe: { sessionId, nativeId } }
      : unsupported
    : rewind
}
