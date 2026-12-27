import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type {
  AgentStatusState,
  AgentType
} from '../../../../../shared/agent-status/contracts/agent-status-types'
import type { WorktreeStatus } from '../../../../../shared/worktree/row-display/worktree-status-rollup'
import { tuiAgentToAgentKind } from '../../../../../shared/agent-status/identity/agent-kind'
import { agentTypeToIconAgent } from '../../../../../shared/agent-status/presentation/agent-type-icon-agent'
import type { AgentKind } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'

export function agentKindForAgentType(agentType: AgentType | null | undefined): AgentKind {
  const tuiAgent = agentTypeToIconAgent(agentType)
  return isTuiAgent(tuiAgent) ? tuiAgentToAgentKind(tuiAgent) : 'other'
}

/** Map explicit agent states to shared visual statuses; blocked and waiting both require permission attention. */
export function mapAgentStatusStateToVisualStatus(state: AgentStatusState): WorktreeStatus {
  switch (state) {
    case 'working':
      return 'working'
    case 'blocked':
    case 'waiting':
      return 'permission'
    case 'done':
      return 'done'
  }
}
