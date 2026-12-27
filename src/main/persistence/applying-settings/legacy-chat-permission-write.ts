import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  isAgentChatPermissionMode,
  publishedLegacyChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { allAgentsPermissionUpdates } from '#shared/agent-launch/permissions/tui-agent-permission-choice'

/** Old dropdown writes use the replacement control's reset; an explicit typed write wins. */
export function legacyChatPermissionWrite(
  settings: GlobalSettings,
  updates: Partial<GlobalSettings>
): Partial<GlobalSettings> {
  const choice =
    'nativeChatPermissionMode' in updates && !('agentPermissionDefault' in updates)
      ? allAgentsPermissionUpdates(
          settings,
          isAgentChatPermissionMode(updates.nativeChatPermissionMode)
            ? updates.nativeChatPermissionMode
            : 'ask',
          updates.agentWorkerHonorAgentPermission
        )
      : {}
  return {
    ...choice,
    nativeChatPermissionMode: publishedLegacyChatPermissionMode({
      ...settings,
      ...updates,
      ...choice
    })
  }
}
