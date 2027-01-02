import { useSyncExternalStore } from 'react'
import { subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { sharedBotOnHost } from '@/lib/workspace/ownership/bot-member-limit'
import { useShallow } from '@/store/shallow'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useBotHostOffline } from '@/lib/bot-host-views'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { useHostAgentPermissionSettings } from '@/runtime/agent-launch-settings/use-host-agent-permission-settings'
import {
  resolveNewChatPermissionForSettings,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode,
  type NewChatPermissionSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { chatAsksNoApprovals } from '#shared/agent-launch/permissions/agent-chat-permission-support'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import type { Bot } from '#shared/bot-types'
import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'

export type BotHostPermissionState =
  | { status: 'ready'; settings: NewChatPermissionSettings | null }
  | { status: 'offline' }
  | { status: 'unknown' }

type BotDefaultPermission =
  | {
      status: 'ready'
      choice: AgentChatPermissionChoice
      fellBackFrom: AgentChatPermissionMode | null
    }
  | { status: 'unknown' }

/** A host's own Agent Permissions via the shared per-host read. Never falls back to this computer's
 *  settings for a paired host. */
export function useBotHostPermissionSettings(
  hostId: ExecutionHostId,
  enabled = true
): BotHostPermissionState {
  const host = parseExecutionHostId(hostId)
  // This computer's setting only for its own bots; a paired web window's local host is its server.
  const ownComputer = host?.kind === 'local' && !isWebClientLocation()
  const shared = useSyncExternalStore(subscribeToBotChanges, () => sharedBotOnHost(hostId))
  const offline = useBotHostOffline(hostId)
  const environmentId = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    !enabled || ownComputer || offline || shared
      ? null
      : host?.kind === 'runtime'
        ? host.environmentId
        : host?.kind === 'local'
          ? (runtimeEnvironments[0]?.id ?? null)
          : null
  )
  const hostSettings = useHostAgentPermissionSettings(environmentId)
  const localSettings = useAppStoreFields(
    ['settings'],
    useShallow((state) =>
      enabled && ownComputer
        ? {
            agentPermissionDefault: state.settings?.agentPermissionDefault,
            agentPermissionOverrides: state.settings?.agentPermissionOverrides,
            nativeChatPermissionMode: state.settings?.nativeChatPermissionMode
          }
        : null
    )
  )
  if (!enabled) {
    return { status: 'unknown' }
  }
  if (ownComputer) {
    return { status: 'ready', settings: localSettings }
  }
  if (offline) {
    return { status: 'offline' }
  }
  if (shared) {
    // It comes with the bot: a teammate can't read its owner's settings.
    const permission = shared.shareViewer?.agentPermission
    return permission
      ? {
          status: 'ready',
          settings: {
            agentPermissionDefault: permission.default,
            agentPermissionOverrides: permission.overrides
          }
        }
      : { status: 'unknown' }
  }
  if (!hostSettings) {
    return { status: 'unknown' }
  }
  return { status: 'ready', settings: hostSettings }
}

/** The new-chat permission the bot's own host starts its conversations in, plus any fallback when
 *  the agent lacks the configured mode. Never falls back to this computer's settings for a paired host. */
export function useBotDefaultPermission(
  bot: Pick<Bot, 'agent' | 'hostId' | 'permissionMode'>,
  options?: { readWhenPinned?: boolean }
): BotDefaultPermission {
  // Resolving reads the team's rule; subscribe so an open view follows it.
  useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess)
  const shouldRead =
    (options?.readWhenPinned || !bot.permissionMode) && !chatAsksNoApprovals(bot.agent)
  const hostPermission = useBotHostPermissionSettings(bot.hostId, shouldRead)
  if (hostPermission.status !== 'ready') {
    return { status: 'unknown' }
  }
  const resolved = resolveNewChatPermissionForSettings(bot.agent, hostPermission.settings)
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
