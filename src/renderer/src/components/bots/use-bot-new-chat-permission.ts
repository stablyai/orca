import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useAppStore } from '@/store'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'
import {
  newChatPermissionModeForSettings,
  type AgentChatPermissionChoice
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { chatAsksNoApprovals } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { Bot } from '../../../../shared/bot-types'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'

/** The new-chat permission the bot's own host starts its conversations in: a paired host's
 *  Agent Permissions, not this computer's; null until that host answers. */
export function useBotNewChatPermission(
  bot: Pick<Bot, 'agent' | 'hostId' | 'permissionMode'>
): AgentChatPermissionChoice | null {
  const host = parseExecutionHostId(bot.hostId)
  // This computer's setting only for its own bots; a paired web window's local host is its server.
  const ownComputer = host?.kind === 'local' && !isWebClientLocation()
  const follows = !bot.permissionMode && !chatAsksNoApprovals(bot.agent)
  const environmentId = useAppStore((state) =>
    !follows || ownComputer
      ? null
      : host?.kind === 'runtime'
        ? host.environmentId
        : host?.kind === 'local'
          ? (state.runtimeEnvironments[0]?.id ?? null)
          : null
  )
  const hostSettings = useHostAgentPermissionSettings(environmentId)
  const localDefault = useAppStore((state) =>
    newChatPermissionModeForSettings(bot.agent, state.settings)
  )
  if (ownComputer) {
    return localDefault
  }
  return hostSettings ? newChatPermissionModeForSettings(bot.agent, hostSettings) : null
}
