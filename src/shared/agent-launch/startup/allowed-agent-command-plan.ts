import type { GlobalSettings } from '../../settings/global-settings-types'
import type { TuiAgent } from '../catalog/tui-agent'
import { withoutBlockedFullAccessWords } from '../permissions/agent-full-access-args'
import { structuredAgentCommandPlan } from './tui-agent-launch-command-override'

/** The Command setting as a chat may run it: a team's rule drops the flags that grant full access. */
export function allowedAgentCommandPlan(
  agent: TuiAgent,
  settings: Partial<Pick<GlobalSettings, 'agentCmdOverrides'>> | null | undefined,
  platform: NodeJS.Platform = process.platform
) {
  const plan = structuredAgentCommandPlan(settings?.agentCmdOverrides?.[agent] ?? '', platform)
  return (
    plan && {
      ...plan,
      prefixArgs: withoutBlockedFullAccessWords(agent, plan.prefixArgs, plan.program)
    }
  )
}
