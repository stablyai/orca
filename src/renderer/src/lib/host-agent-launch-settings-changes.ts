import type {
  AgentLaunchSettingsMutation,
  AgentLaunchSettingsSource
} from '#shared/agent-launch/choices/agent-launch-settings'

export type AgentLaunchSettingsOwner = {
  environmentId: string
  pairingRevision?: number
  runtimeId?: string
}

type SettingsListener = (
  owner: AgentLaunchSettingsOwner,
  mutation?: AgentLaunchSettingsMutation
) => void
const settingsListeners = new Set<SettingsListener>()

export function subscribeHostAgentLaunchSettings(listener: SettingsListener): () => void {
  settingsListeners.add(listener)
  return () => {
    settingsListeners.delete(listener)
  }
}

export function announceHostAgentLaunchSettings(
  owner: AgentLaunchSettingsOwner,
  mutation?: AgentLaunchSettingsMutation
): void {
  settingsListeners.forEach((listener) => listener(owner, mutation))
}

const LAUNCH_SETTING_KEYS = new Set<string>([
  'defaultTuiAgent',
  'disabledTuiAgents',
  'agentCmdOverrides',
  'agentLaunchChoices',
  'agentDefaultArgs',
  'agentDefaultEnv',
  'agentPermissionDefault',
  'agentPermissionOverrides'
] satisfies (keyof AgentLaunchSettingsSource)[])

/** The host reported changed settings, from any client. */
export function announceHostSettingsChanged(
  owner: AgentLaunchSettingsOwner,
  keys: readonly string[]
): void {
  if (keys.some((key) => LAUNCH_SETTING_KEYS.has(key))) {
    announceHostAgentLaunchSettings(owner)
  }
}
