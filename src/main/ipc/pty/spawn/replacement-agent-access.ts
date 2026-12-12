import {
  AgentAccessPolicySchema,
  hasAgentAccessRules
} from '../../../../shared/agent-accounts/access/agent-access-policy'
import type { AgentAccessStore } from '../../../agent-launch/access/project-agent-access'

/** Only managed replacements subject to this host's policy need preparation before the stop. */
export function replacementAgentAccessRequired(
  store: AgentAccessStore | undefined,
  input: {
    command?: string
    launchAgent?: string
    agentLaunch?: unknown
    resumeProviderSession?: unknown
    launchConfig?: unknown
  }
): boolean {
  const raw = store?.getSettings().agentAccessPolicy
  if (
    !store ||
    raw === undefined ||
    (!input.command &&
      !input.launchAgent &&
      input.agentLaunch === undefined &&
      !input.resumeProviderSession &&
      !input.launchConfig)
  ) {
    return false
  }
  const parsed = AgentAccessPolicySchema.safeParse(raw)
  if (!parsed.success) {
    return true
  }
  return hasAgentAccessRules(parsed.data)
}
