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
    | 'activeClaudeManagedAccountId'
    | 'activeClaudeManagedAccountIdsByRuntime'
    | 'nativeChatSessionOptions'
    | 'nativeChatPermissionMode'
  >
>

export function agentPickerChoiceSeeds(
  agent: TuiAgent,
  settings: AgentPickerDefaultSettings | null | undefined,
  source: 'configured' | 'chat' = 'configured'
): Pick<AgentPickerEntry, 'terminal' | 'structured' | 'arguments' | 'inheritsChatSpeed'> {
  const profile = projectAgentLaunchProfile(agent, settings, { target: 'structured' })
  const { model, permissionMode, ...options } =
    structuredLaunchSeedOptions(settings, agent, source) ?? {}
  const configured = settings?.agentLaunchChoices?.codex?.options
  const inheritsChatSpeed =
    source === 'chat' &&
    agent === 'codex' &&
    configured?.serviceTier === undefined &&
    configured?.fastMode === undefined
  return {
    ...(inheritsChatSpeed ? { inheritsChatSpeed } : {}),
    terminal: profile.choices,
    structured: {
      ...(model ? { model } : {}),
      options,
      ...(isAgentChatPermissionChoice(permissionMode) ? { permissionMode } : {})
    },
    arguments: profile.args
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
