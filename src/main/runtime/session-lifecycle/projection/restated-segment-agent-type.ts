import type { AgentType } from '../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { sameAgentIdentity } from '../../../../shared/agent-status/title/agent-title-owner'
import { resolveExplicitTerminalTitleAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import type { RuntimeAgentRowSnapshot } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { HookLiveAgentRow } from '../../workspaces/process-listing/hook-live-agent-row'
import { terminalTitleBlocksExplicitAgentStatus } from '../../workspaces/process-listing/runtime-worktree-status-projection'

/** The agent a title-derived Done names for the turn end it restates, when the pane has no owner.
 *  Why: the restated end is the shown turn's, so it names that turn's agent even once its hook row
 *  ages past freshness; clients read it as agent evidence. A session-only row outlives its agent,
 *  a shell title means the agent quit, and a title naming another agent means that agent runs. */
export function restatedSegmentAgentType(
  restatedSegment: HookLiveAgentRow | RuntimeAgentRowSnapshot | AgentStatusIpcPayload | null,
  ptyTitle: string | null
): AgentType | undefined {
  if (
    !restatedSegment ||
    ('providerSessionOnly' in restatedSegment && restatedSegment.providerSessionOnly) ||
    terminalTitleBlocksExplicitAgentStatus(ptyTitle)
  ) {
    return undefined
  }
  const agentType = ('payload' in restatedSegment ? restatedSegment.payload : restatedSegment)
    .agentType
  const titleAgentType = ptyTitle ? resolveExplicitTerminalTitleAgentType(ptyTitle) : null
  return agentType && (!titleAgentType || sameAgentIdentity(titleAgentType, agentType))
    ? agentType
    : undefined
}
