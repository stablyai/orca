import { formatAgentTypeLabel } from '../../agent-status/presentation/agent-type-label'
import { resolveCustomAgentLabel } from '../../agent-status/presentation/custom-agent-label-registry'

/** The English name hosts write into agent words, so readers can match host text exactly. */
export function agentHostName(agent: string): string {
  return resolveCustomAgentLabel(agent) ?? formatAgentTypeLabel(agent)
}
