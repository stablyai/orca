import { migrateAgentPermissionChoice } from '../../../../shared/agent-launch/permissions/tui-agent-permission-lift'
import { normalizeDefaultTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import type {
  AgentLaunchSettings,
  AgentLaunchSettingsSource
} from '../../../../shared/agent-launch/choices/agent-launch-settings'

/** Historical projections compose permission/model flags; restore their existing typed meaning. */
export function hostAgentLaunchSettingsSource(
  snapshot: AgentLaunchSettings,
  platform?: NodeJS.Platform
): AgentLaunchSettingsSource {
  const permission = snapshot.agentPermission
  const choices = snapshot.agentChoices
  return {
    // Another build's host can report an agent this one doesn't know as its default.
    defaultTuiAgent: normalizeDefaultTuiAgent(snapshot.defaultTuiAgent),
    disabledTuiAgents: snapshot.disabledTuiAgents,
    agentCmdOverrides: snapshot.agentCmdOverrides,
    ...migrateAgentPermissionChoice(
      {
        agentDefaultArgs: choices?.userArgs ?? permission?.userArgs ?? snapshot.agentDefaultArgs,
        ...(choices ? { agentLaunchChoices: choices.defaults } : {}),
        ...(permission
          ? {
              agentPermissionDefault: permission.default,
              agentPermissionOverrides: permission.overrides
            }
          : {})
      },
      platform
    )
  }
}
