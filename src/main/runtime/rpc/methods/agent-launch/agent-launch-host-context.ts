import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { RpcContext } from '../../core'

/** An in-process launch: `onSurfacePublished` sees the tab as it is published; an aborted
 *  `signal` (its caller gave up) stops the launch at its next boundary. */
export type HostLaunchContext = RpcContext & {
  agentLaunchPolicy?: {
    onSurfacePublished?: (surface: AgentLaunchResult) => void
    signal?: AbortSignal
    deliverTerminalPromptAfterStart?: true
  }
}

export function pluginAgentLaunchPolicy(
  context: RpcContext
): HostLaunchContext['agentLaunchPolicy'] {
  const onSurfacePublished = context.plugin?.onAgentLaunchPublished
  return onSurfacePublished
    ? { onSurfacePublished, signal: context.signal, deliverTerminalPromptAfterStart: true }
    : undefined
}
