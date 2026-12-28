import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import {
  structuredAgentPermissionModes,
  type AgentChatPermissionModeSupport
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { readRegisteredAgentPermissionModes } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'
import { useAppStore } from '@/store'

/** Permission modes a bot agent offers, covering built-ins and registered custom ACP agents. */
export function botAgentPermissionSupport(agent: string): AgentChatPermissionModeSupport | null {
  const custom = useAppStore
    .getState()
    .settings?.customAcpAgents?.find((entry) => entry.id === agent)
  const declared =
    readRegisteredAgentPermissionModes(agent) ??
    (custom ? customAcpAgentPermissionModes(custom) : undefined)
  return structuredAgentPermissionModes(agent, declared)
}
