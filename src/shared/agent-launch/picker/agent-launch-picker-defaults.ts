import { isAgentPermissionChoice } from '../permissions/tui-agent-permission-choice'
import { projectAgentLaunchProfile } from '../choices/agent-launch-profile'
import { structuredLaunchSeedOptions } from '../../native-chat/input/session-options/native-chat-session-option-defaults'
import { isAgentChatPermissionChoice } from '../permissions/agent-chat-permission-mode'
import { isPlainRecord } from '../../validation/plain-record'
import type { GlobalSettings } from '../../settings/global-settings-types'
import type { TuiAgent } from '../catalog/tui-agent'
import type { AgentPickerEntry } from './agent-launch-picker'

export type AgentPickerDefaultSettings = Partial<
  Pick<
    GlobalSettings,
    | 'agentLaunchChoices'
    | 'agentDefaultArgs'
    | 'agentPermissionDefault'
    | 'agentPermissionOverrides'
    | 'nativeChatSessionOptions'
    | 'nativeChatPermissionMode'
  >
>

export function agentPickerChoiceSeeds(
  agent: TuiAgent,
  settings: AgentPickerDefaultSettings | null | undefined,
  source: 'configured' | 'chat' = 'configured'
): Pick<AgentPickerEntry, 'terminal' | 'structured' | 'arguments'> {
  const profile = projectAgentLaunchProfile(agent, settings, { target: 'structured' })
  return {
    terminal: profile.choices,
    structured: agentPickerChatDefaults(structuredLaunchSeedOptions(settings, agent, source)),
    arguments: profile.args
  }
}

export function agentPickerChatDefaults(
  seed: Record<string, string> | undefined
): AgentPickerEntry['structured'] {
  const { model, permissionMode, rememberedServiceTier, ...options } = seed ?? {}
  return {
    ...(model ? { model } : {}),
    options,
    ...(rememberedServiceTier ? { rememberedServiceTier } : {}),
    ...(isAgentChatPermissionChoice(permissionMode) ? { permissionMode } : {})
  }
}

export function usableAgentPickerDefaultSettings(
  value: unknown
): value is AgentPickerDefaultSettings {
  const argsRecord = (value: unknown) =>
    value === undefined ||
    (isPlainRecord(value) && Object.values(value).every((v) => typeof v === 'string'))
  const permissionsRecord = (value: unknown) =>
    value === undefined ||
    (isPlainRecord(value) && Object.values(value).every(isAgentPermissionChoice))
  return (
    isPlainRecord(value) &&
    argsRecord(value.agentDefaultArgs) &&
    permissionsRecord(value.agentPermissionOverrides) &&
    (value.agentPermissionDefault === undefined ||
      isAgentPermissionChoice(value.agentPermissionDefault)) &&
    (value.agentPermission === undefined ||
      (isPlainRecord(value.agentPermission) &&
        isAgentPermissionChoice(value.agentPermission.default) &&
        argsRecord(value.agentPermission.userArgs) &&
        permissionsRecord(value.agentPermission.overrides)))
  )
}
