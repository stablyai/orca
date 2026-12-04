import {
  hasReachedAppVersion,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import type {
  AgentChatPermissionChoice,
  AgentChatPermissionMode
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { AgentCliInstallationError } from '../../native-chat/agent-launch/agent-cli-installation-error'
import type { AcpLaunchSpec } from './acp-launch-contract'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpSelectChoices } from '../options/acp-select-choices'
import { AgentSessionAcquisitionRefusal } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

/** Some accounts or org policies omit Auto from the session's permission selector. */
export function assertAutoPermissionOffered(
  options: readonly SessionConfigOption[],
  configId: string,
  requested: string,
  agentName: string
): void {
  const selector = options.find((option) => option.id === configId)
  const choices = selector?.type === 'select' ? acpSelectChoices(selector) : []
  if (choices.length > 0 && !choices.some((item) => item.value === requested)) {
    throw new AgentSessionAcquisitionRefusal(
      `${agentName} did not offer ${requested}`,
      'autoPermissionUnavailable'
    )
  }
}

/** The session modes a launch reports as Orca's: a full-access launch holds only that mode. */
function acpLaunchPermissionModes(
  spec: Pick<AcpLaunchSpec, 'permissionModeConfig'>,
  fullAccess: boolean
): Readonly<Partial<Record<AgentChatPermissionMode, string>>> | undefined {
  const config = spec.permissionModeConfig
  if (!config?.fullAccessAtLaunch) {
    return config?.values
  }
  const { 'full-access': fullAccessMode, ...others } = config.values
  return fullAccess ? { 'full-access': fullAccessMode } : others
}

/** A launch's permission facts: Orca's session modes, the starting choice, and whether the agent's
 *  own arguments hold full access, which only a restart can take away. */
export function acpLaunchPermission(
  spec: Pick<AcpLaunchSpec, 'permissionModeConfig' | 'args'>,
  fullAccess: boolean,
  permission: AgentChatPermissionChoice | undefined
) {
  const args = (grant: boolean) => spec.args({ fullAccess: grant, pluginDirs: [] }).join('\0')
  return {
    permissionModes: acpLaunchPermissionModes(spec, fullAccess),
    permission: permission ?? 'ask',
    launchArgsGrantFullAccess: fullAccess && args(true) !== args(false)
  }
}

/** Resolves the permission-mode contract for `launchedVersion`; unknown versions fail closed. */
export function resolveAcpPermissionModeSpec(
  spec: AcpLaunchSpec,
  launchedVersion: string | null | undefined,
  permissionMode: AgentChatPermissionChoice | undefined,
  allowUserOverrides: boolean
): AcpLaunchSpec {
  const minimumVersion = spec.permissionModeConfig?.minimumVersion
  if (
    !minimumVersion ||
    !launchedVersion ||
    !isValidAppVersion(launchedVersion) ||
    hasReachedAppVersion(launchedVersion, minimumVersion)
  ) {
    return spec
  }
  if (allowUserOverrides && permissionMode === 'auto') {
    throw AgentCliInstallationError.tooOld(spec.agent, {
      version: launchedVersion,
      minimumVersion
    })
  }
  return { ...spec, permissionModeConfig: undefined }
}

/** Whether Orca answers the agent's permission requests itself under full access. */
export function acpAnswersRequests(spec: Pick<AcpLaunchSpec, 'permissionModeConfig'>) {
  return !spec.permissionModeConfig || spec.permissionModeConfig.fullAccessAnswersRequests === true
}

/** Resolves the Ask permission config write for a headless text task, or null when not applicable. */
export function resolveAcpTextTaskAskWrite(
  spec: Pick<AcpLaunchSpec, 'permissionModeConfig' | 'dialect'>,
  configOptions: readonly SessionConfigOption[] | null | undefined
): { configId: string; value: string } | null {
  const config = spec.permissionModeConfig
  if (!config) {
    return null
  }
  const category = spec.dialect.permissionConfig?.category ?? 'mode'
  const option = configOptions?.find(
    (entry) => entry.category === category && entry.type === 'select'
  )
  return {
    configId: option?.id ?? spec.dialect.permissionConfig?.defaultId ?? 'mode',
    value: config.values.ask
  }
}
