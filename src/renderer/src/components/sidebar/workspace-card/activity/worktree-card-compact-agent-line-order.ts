import type { DashboardAgentRow as DashboardAgentRowData } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { agentRowStoppingLabel } from '@/lib/agent-status/presentation/agent-row-stopping-label'
import type { Translate } from '@/i18n/use-translate'

/** Lead with statuses the dot cannot express so truncation cuts the prompt instead; monitoring has its own glyph. */
export function getCompactAgentLineOrder(
  agent: DashboardAgentRowData,
  primary: string,
  secondary: string,
  t?: Translate,
  /** What a hook or script asked for reads first: the dot does not say it. */
  asked = false
): { leadingText: string; trailingText: string } {
  const statusLeads = asked || secondary === agentRowStoppingLabel(agent.entry, agent.state, t)
  const leadingText = statusLeads ? secondary : primary
  const trailingText = statusLeads ? primary : secondary
  return { leadingText, trailingText: trailingText === leadingText ? '' : trailingText }
}
