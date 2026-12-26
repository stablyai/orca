import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '../../../../../shared/agent-status/presentation/agent-type-label'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'

export function structuredAgentLabel(agent: AgentType): string {
  return (
    getAgentCatalog().find((entry) => entry.id === agent)?.label ??
    formatAgentTypeLabel(agent, agent)
  )
}
