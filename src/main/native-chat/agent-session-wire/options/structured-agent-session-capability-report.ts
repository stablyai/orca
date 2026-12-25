import { readAcpForkSupport } from '../../../acp/capabilities/acp-fork-support'
import type { AgentSessionCapabilities } from '../../../../shared/agent-session/capabilities/agent-session-capabilities'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'

type CapabilityReport = Pick<
  AgentSessionOptionsResult,
  'forkSupport' | 'conversationCommands' | 'compactInstructions' | 'acceptsImages' | 'steering'
>

/** Live children may narrow declared capabilities, never expand them — except adapters whose
 *  steering support is confirmed only by the running agent. */
export function structuredAgentSessionCapabilityReport({
  agent,
  capabilities,
  liveSteering,
  live,
  reported
}: {
  agent: string
  capabilities: AgentSessionCapabilities | null
  liveSteering: boolean
  live: Pick<AgentSessionOptionsResult, 'forkSupport' | 'steering'> | null
  reported: Pick<AgentSessionOptionsResult, 'acceptsImages' | 'steering'>
}): CapabilityReport {
  const { fork, portableFork, compact, compactInstructions, imagePrompts, steering } =
    capabilities ?? {}
  return {
    forkSupport:
      fork === 'checkpoint' || fork === 'portable' || portableFork
        ? 'supported'
        : fork === 'tip'
          ? (live?.forkSupport ?? readAcpForkSupport(agent))
          : 'unsupported',
    conversationCommands: compact ? ['clear', 'compact'] : ['clear'],
    ...(compact && compactInstructions ? { compactInstructions: true } : {}),
    acceptsImages: imagePrompts === true && reported.acceptsImages !== false,
    steering: liveSteering
      ? (live?.steering ?? 'queue')
      : steering === 'inject' && reported.steering === 'queue'
        ? 'queue'
        : steering
  }
}
