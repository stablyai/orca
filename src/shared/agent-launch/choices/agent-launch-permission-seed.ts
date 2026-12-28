import { isTuiAgent } from '../catalog/tui-agent-config'
import {
  agentPermissionChoices,
  applyAllAgentsPermission,
  hasTypedAgentPermission,
  type AgentPermissionChoice,
  type AgentPermissionGlobalSettings
} from '../permissions/tui-agent-permission-choice'

export type AgentPermissionSeed = {
  choice: AgentPermissionChoice
  /** Keyed by the sender's agent ids, which can include agents this host doesn't know. */
  overrides: Partial<Record<string, AgentPermissionChoice>>
}

/** A host nobody has chosen a permission on: the product default for every agent. */
export function isUntouchedAgentPermission(settings: AgentPermissionGlobalSettings): boolean {
  return (
    hasTypedAgentPermission(settings) &&
    settings.agentPermissionDefault === 'full-access' &&
    Object.keys(settings.agentPermissionOverrides ?? {}).length === 0
  )
}

/** Applied inside the host's settings write, so a choice made after the caller looked always wins. */
export function seedPermissionUpdates(
  settings: AgentPermissionGlobalSettings,
  seed: AgentPermissionSeed
): AgentPermissionGlobalSettings {
  if (!isUntouchedAgentPermission(settings)) {
    return {}
  }
  const all = applyAllAgentsPermission(settings, seed.choice)
  const overrides = { ...all.agentPermissionOverrides }
  for (const [agent, choice] of Object.entries(seed.overrides)) {
    if (!choice) {
      continue
    }
    if (!isTuiAgent(agent)) {
      // Kept for when this host is upgraded: a later seed can't fill in what this one dropped.
      Object.assign(overrides, { [agent]: choice })
    } else if (agentPermissionChoices(agent).includes(choice)) {
      // A known agent's choice this host lacks stays on the all-agents choice.
      overrides[agent] = choice
    }
  }
  return { agentPermissionDefault: all.agentPermissionDefault, agentPermissionOverrides: overrides }
}
