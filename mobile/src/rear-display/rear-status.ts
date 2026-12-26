import { TUI_AGENT_DISPLAY_NAMES } from '../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { formatAgentTypeLabel } from '../../../src/shared/agent-status/presentation/agent-type-label'
import {
  byStatusThenRecent,
  everyRow,
  hostAgents,
  rowNeedsYou,
  type AgentListInput
} from '../agents/agent-list-rows'

function activity(tool: string | null) {
  if (!tool) {
    return null
  }
  switch (tool.toLowerCase()) {
    case 'edit':
    case 'multiedit':
    case 'write':
    case 'apply_patch':
      return 'edit'
    case 'grep':
    case 'glob':
    case 'read':
    case 'list':
      return 'read'
    case 'bash':
    case 'shell':
    case 'exec_command':
    case 'powershell':
      return 'run'
    default:
      return null
  }
}

// Only send known product names and fixed status codes to the outward-facing view.
export function rearStatus(input: AgentListInput) {
  const sources = input.hosts.map(({ id }) => hostAgents(input, id)).filter((host) => host.live)
  const counts = sources.map((host) => {
    const agents = everyRow(host.roots)
    return {
      hostId: host.hostId,
      at: host.seenAt,
      summary: {
        kind: 'tasks' as const,
        total: agents.length,
        running: agents.filter((row) => row.dotState === 'working' || row.dotState === 'monitoring')
          .length,
        waiting: agents.filter(rowNeedsYou).length,
        done: agents.filter((row) => row.dotState === 'done').length
      },
      agents
    }
  })
  const agents = counts.flatMap((host) => host.agents).sort(byStatusThenRecent)
  const rows = agents.map(({ dotState, entry: { agent } }) => ({
    name:
      agent.agentType && Object.hasOwn(TUI_AGENT_DISPLAY_NAMES, agent.agentType)
        ? formatAgentTypeLabel(agent.agentType)
        : 'Agent',
    state: dotState,
    activity: dotState === 'working' ? activity(agent.toolName) : null
  }))
  return {
    live: sources.length,
    total: input.hosts.length,
    rows,
    counts: counts.map(({ hostId, at, summary }) => ({ hostId, at, summary })),
    running: counts.reduce((sum, host) => sum + host.summary.running, 0),
    waiting: counts.reduce((sum, host) => sum + host.summary.waiting, 0),
    done: counts.reduce((sum, host) => sum + host.summary.done, 0)
  }
}
