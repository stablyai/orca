import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'

export function structuredAgentLabel(agent: AgentType, executionHostId?: string): string {
  return getAgentLabel(agent, executionHostId)
}
