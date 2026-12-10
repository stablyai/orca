import { useShallow } from 'zustand/react/shallow'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAppStore } from '@/store'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'
import {
  resolveNewChatPermissionForSettings,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { chatAsksNoApprovals } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { Bot } from '../../../../shared/bot-types'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'

export type BotDefaultPermission =
  | {
      status: 'ready'
      choice: AgentChatPermissionChoice
      fellBackFrom: AgentChatPermissionMode | null
    }
  | { status: 'unknown' }

/** The new-chat permission the bot's own host starts its conversations in, plus any fallback when
 *  the agent lacks the configured mode. Never falls back to this computer's settings for a paired host. */
export function useBotDefaultPermission(
  bot: Pick<Bot, 'agent' | 'hostId' | 'permissionMode'>,
  options?: { readWhenPinned?: boolean }
): BotDefaultPermission {
  const host = parseExecutionHostId(bot.hostId)
  // This computer's setting only for its own bots; a paired web window's local host is its server.
  const ownComputer = host?.kind === 'local' && !isWebClientLocation()
  const shouldRead =
    (options?.readWhenPinned || !bot.permissionMode) && !chatAsksNoApprovals(bot.agent)
  const offline = useBotHostOffline(bot.hostId)
  const environmentId = useAppStore((state) =>
    !shouldRead || ownComputer || offline
      ? null
      : host?.kind === 'runtime'
        ? host.environmentId
        : host?.kind === 'local'
          ? (state.runtimeEnvironments[0]?.id ?? null)
          : null
  )
  const hostSettings = useHostAgentPermissionSettings(environmentId)
  const localSettings = useAppStore(
    useShallow((state) =>
      ownComputer
        ? {
            agentPermissionDefault: state.settings?.agentPermissionDefault,
            agentPermissionOverrides: state.settings?.agentPermissionOverrides,
            nativeChatPermissionMode: state.settings?.nativeChatPermissionMode
          }
        : null
    )
  )
  if (ownComputer) {
    const resolved = resolveNewChatPermissionForSettings(bot.agent, localSettings)
    return resolved ? { status: 'ready', ...resolved } : { status: 'unknown' }
  }
  if (offline || !hostSettings) {
    return { status: 'unknown' }
  }
  const resolved = resolveNewChatPermissionForSettings(bot.agent, hostSettings)
  return resolved ? { status: 'ready', ...resolved } : { status: 'unknown' }
}

/** The new-chat permission the bot's own host starts its conversations in: a paired host's
 *  Agent Permissions, not this computer's; null until that host answers. */
export function useBotNewChatPermission(
  bot: Pick<Bot, 'agent' | 'hostId' | 'permissionMode'>
): AgentChatPermissionChoice | null {
  const resolved = useBotDefaultPermission(bot)
  return resolved.status === 'ready' ? resolved.choice : null
}
