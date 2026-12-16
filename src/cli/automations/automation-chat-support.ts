import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import { resolveStructuredNativeChatSupport } from '../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  AGENT_SESSION_AGENTS_METHOD,
  decodeAgentSessionAgentsResult
} from '../../shared/agent-session/agent-discovery/agent-session-registered-agents'
import { STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY } from '../../shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { formatAgentTypeLabel } from '../../shared/agent-status/presentation/agent-type-label'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'

/** Refuses a Chat surface the writing host could not start, as the editor's Open in picker does. */
export async function assertAutomationChatAgent(
  client: RuntimeClient,
  capabilities: readonly string[],
  agent: TuiAgent
): Promise<void> {
  const registered = capabilities.includes(
    STRUCTURED_AGENT_SESSION_REGISTERED_AGENTS_RUNTIME_CAPABILITY
  )
    ? decodeAgentSessionAgentsResult(
        (await client.call<unknown>(AGENT_SESSION_AGENTS_METHOD, {})).result
      )
    : null
  // The writer runs the automation, so it is the local host here.
  const support = resolveStructuredNativeChatSupport({
    agent,
    executionHostId: 'local',
    hostCapabilities: capabilities,
    ...(registered ? { hostStructuredAgents: registered.map((row) => row.agent) } : {})
  })
  if (support.supported) {
    return
  }
  const label = formatAgentTypeLabel(agent)
  if (support.blocker === 'agent-without-structured-session') {
    throw new RuntimeClientError(
      'invalid_argument',
      `${label} can't run an automation in Chat. Use --surface terminal, or a provider that supports Chat.`
    )
  }
  throw new RuntimeClientError(
    'incompatible_runtime',
    `This host's Orca can't run ${label} automations in Chat. Update Orca on that host, or use --surface terminal.`
  )
}
