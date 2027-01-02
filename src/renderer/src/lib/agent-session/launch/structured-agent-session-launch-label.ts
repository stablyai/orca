import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import type { HostStructuredAgentsStatuses } from '@/runtime/native-chat/agent-catalogs/host-structured-agents'

export function structuredAgentLabel(
  agent: AgentType,
  executionHostId?: string,
  statuses?: HostStructuredAgentsStatuses
): string {
  return getAgentLabel(agent, executionHostId, statuses)
}
