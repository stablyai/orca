import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { HOST_GROUP_ROUTE, type HostStackRouteTarget } from '../../navigation/host-stack-navigation'
import { chatPaneKeySessionId } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { shareIdOfSharedHostEnvironment } from '../../../../src/shared/workspace/identity/shared-folder-workspace-id'
import { botGroupIdOfRoomPaneKey } from '../../../../src/shared/bots/chats/bot-notification-pane-keys'
import { mobileSessionRouteTarget } from '../../session/mobile-session-route'
import { mobileSessionAccessTarget } from '../../session/mobile-session-item-target'
import type { HostCredentialStatus } from '../../host-catalog/host-profile'

export const HOST_SHARED_AGENT_ROUTE = '[hostId]/shared/[environmentId]'
export const HOST_SHARED_AGENT_CHAT_ROUTE = '[hostId]/shared/[environmentId]/[sessionId]'

export type NotificationNavigationOptions = {
  knownHostIds?: ReadonlySet<string>
  credentialStatusByHostId?: ReadonlyMap<string, HostCredentialStatus>
}

function readNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

// Host-only taps need no stack coordination; sessionTarget identifies deep workspace destinations.
export type NotificationNavigationTarget = Readonly<{
  hostId: string
  sessionTarget: HostStackRouteTarget | null
  credentialRecovery?: 'retry' | 're-pair'
}>

export function notificationCredentialRecoveryRoute(
  target: NotificationNavigationTarget
): '/' | '/pair-scan' | null {
  if (target.credentialRecovery === 're-pair') {
    return '/pair-scan'
  }
  return target.credentialRecovery === 'retry' ? '/' : null
}

export function getNotificationNavigationTarget(
  data: unknown,
  options: NotificationNavigationOptions = {}
): NotificationNavigationTarget | null {
  if (!data || typeof data !== 'object') {
    return null
  }

  const record = data as Record<string, unknown>
  const hostId = readNonEmptyString(record.hostId)
  if (!hostId) {
    return null
  }
  if (options.knownHostIds && !options.knownHostIds.has(hostId)) {
    return null
  }

  const worktreeId = readNonEmptyString(record.worktreeId)
  const paneKey = readNonEmptyString(record.paneKey)
  const groupId = botGroupIdOfRoomPaneKey(paneKey)
  const rawExecutionHost = readNonEmptyString(record.executionHost)
  const executionHost = parseExecutionHostId(rawExecutionHost)
  const hasExecutionHost =
    record.executionHost !== undefined &&
    record.executionHost !== null &&
    !(typeof record.executionHost === 'string' && rawExecutionHost === null)
  const invalidGroupExecutionHost =
    hasExecutionHost &&
    rawExecutionHost?.trim() !== LOCAL_EXECUTION_HOST_ID &&
    executionHost?.kind !== 'runtime' &&
    executionHost?.kind !== 'ssh'
  const sharedEnvironmentId =
    executionHost?.kind === 'runtime' &&
    shareIdOfSharedHostEnvironment(executionHost.environmentId) !== null
      ? executionHost.environmentId
      : null
  const sharedSessionId =
    sharedEnvironmentId !== null && paneKey ? chatPaneKeySessionId(paneKey) : null
  const accessRequestId = readNonEmptyString(record.accessRequestId)
  const credentialStatus = options.credentialStatusByHostId?.get(hostId)
  return {
    hostId,
    sessionTarget:
      sharedEnvironmentId !== null
        ? sharedSessionId !== null
          ? {
              name: HOST_SHARED_AGENT_CHAT_ROUTE,
              params: { hostId, environmentId: sharedEnvironmentId, sessionId: sharedSessionId }
            }
          : {
              name: HOST_SHARED_AGENT_ROUTE,
              params: { hostId, environmentId: sharedEnvironmentId }
            }
        : groupId
          ? invalidGroupExecutionHost
            ? null
            : {
                name: HOST_GROUP_ROUTE,
                params: {
                  hostId,
                  groupId,
                  ...(executionHost?.kind === 'runtime' ? { executionHost: executionHost.id } : {})
                }
              }
          : worktreeId
            ? mobileSessionRouteTarget({
                hostId,
                worktreeId,
                paneKey: paneKey ?? undefined,
                // An access request's push opens its decision in the bot's panel.
                ...(accessRequestId ? { botItem: mobileSessionAccessTarget(accessRequestId) } : {}),
                ...(executionHost?.kind === 'runtime' ? { executionHost: executionHost.id } : {})
              })
            : null,
    ...(credentialStatus === 'missing'
      ? { credentialRecovery: 're-pair' as const }
      : credentialStatus === 'temporarily-unavailable'
        ? { credentialRecovery: 'retry' as const }
        : {})
  }
}
