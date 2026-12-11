import type { AgentLaunchResult } from '../../../../../shared/agent-launch/contracts/agent-launch-intent'
import type { AgentLaunchParams } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-params'
import type { StructuredAgentResolutionOperation } from '../../../../native-chat/agent-launch/structured-agent-command-resolution'
import { isHostShuttingDown } from '../../../../startup/quit/host-shutdown-state'
import type { RpcContext } from '../../core'

export class PluginChatPromptRequiredError extends Error {
  static readonly message = 'chat launches need a prompt'

  constructor() {
    super(PluginChatPromptRequiredError.message)
  }
}

/** An in-process launch: `onSurfacePublished` sees the tab as it is published; an aborted
 *  `signal` (its caller gave up) stops the launch at its next boundary. */
export type HostLaunchContext = RpcContext & {
  agentLaunchPolicy?: {
    onSurfacePublished?: (surface: AgentLaunchResult) => void
    signal?: AbortSignal
    deliverTerminalPromptAfterStart?: true
    assertActive?: () => void
  }
}

export function pluginAgentLaunchPolicy(
  context: RpcContext
): HostLaunchContext['agentLaunchPolicy'] {
  const plugin = context.plugin
  const onSurfacePublished = plugin?.onAgentLaunchPublished
  return onSurfacePublished
    ? {
        onSurfacePublished,
        signal: context.signal,
        deliverTerminalPromptAfterStart: true,
        assertActive: plugin?.assertActive
      }
    : undefined
}

/** Guard preparation as well as creation. Terminal-only plugin calls keep their original path. */
export function pluginStructuredLaunchResolution(
  params: Pick<AgentLaunchParams, 'surface'>,
  context: HostLaunchContext
): StructuredAgentResolutionOperation | undefined {
  if (params.surface === 'terminal' || !context.agentLaunchPolicy) {
    return undefined
  }
  return {
    signal: context.agentLaunchPolicy.signal,
    current: () => {
      context.agentLaunchPolicy?.assertActive?.()
      return !isHostShuttingDown()
    }
  }
}
