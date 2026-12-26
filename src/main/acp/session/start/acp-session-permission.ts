import {
  hasReachedAppVersion,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import { AgentCliInstallationError } from '../../../native-chat/agent-launch/agent-cli-installation-error'
import { AgentSessionAcquisitionRefusal } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

const AUTO_SESSION_PERMISSION_MINIMUM_VERSION: Partial<Record<TuiAgent, string>> = {
  grok: '2.0.25'
}

export function acpSessionPermissionMeta(
  agent: TuiAgent,
  permission: AgentChatPermissionChoice
): Readonly<Record<string, unknown>> | undefined {
  return agent === 'grok' && permission !== 'own' ? { autoMode: permission === 'auto' } : undefined
}

export function assertAcpSessionPermissionAvailable(
  agent: TuiAgent,
  wanted: AgentChatPermissionChoice | undefined,
  launchVersion: string | undefined,
  agentVersion: string | undefined
): void {
  const minimumVersion = AUTO_SESSION_PERMISSION_MINIMUM_VERSION[agent]
  if (wanted !== 'auto' || !minimumVersion) {
    return
  }
  const version =
    (launchVersion && isValidAppVersion(launchVersion) ? launchVersion : null) ??
    (agentVersion && isValidAppVersion(agentVersion) ? agentVersion : null)
  if (version === null) {
    throw new AgentSessionAcquisitionRefusal(
      `${agent} did not report a version that supports Auto-review in chat. Update ${agent}.`,
      'autoPermissionUnavailable'
    )
  }
  if (!hasReachedAppVersion(version, minimumVersion)) {
    throw AgentCliInstallationError.tooOld(agent, { version, minimumVersion })
  }
}

export function applyAcpPermission(
  applied: Map<string, string>,
  spec: Pick<AcpLaunchSpec, 'agent' | 'permissionModeConfig'>,
  fullAccess: boolean,
  permission: AgentChatPermissionChoice | undefined
): void {
  if (spec.permissionModeConfig) {
    return
  }
  applied.set(
    'permissionMode',
    permission === 'auto' && spec.agent === 'grok' ? 'auto' : fullAccess ? 'full-access' : 'ask'
  )
}
