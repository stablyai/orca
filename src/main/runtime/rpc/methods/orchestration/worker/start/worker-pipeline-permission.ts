import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentLaunchPreferences } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { narrowStructuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'

export function pipelineTerminalPermission(
  permission: AgentChatPermissionChoice | undefined,
  preferences: AgentLaunchPreferences | undefined
) {
  return permission
    ? {
        sessionOptions: {
          ...narrowStructuredLaunchSeedOptions(preferences),
          permissionMode: permission
        }
      }
    : {}
}
