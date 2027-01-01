import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'

/** The English name hosts write into agent words, so readers can match host text exactly. */
export function agentHostName(agent: string): string {
  return formatAgentTypeLabel(agent)
}
