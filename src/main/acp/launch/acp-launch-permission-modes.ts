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

export type AcpPermissionModeConfig = {
  /** Oldest CLI version whose ACP session advertises this selector; older supported CLIs
   *  fall back to Orca-answered Ask/Full access and refuse `auto` as too old. */
  minimumVersion?: string
  values: { ask: string } & Partial<Record<AgentChatPermissionMode, string>>
  /** A stricter native sandbox for read-only and tool-free runs, including resumed sessions. */
  readOnly?: { args: readonly string[]; mode: string }
  /** An interactive Ask launch can offer a later mode switch without starting in that mode. */
  interactiveAskArgs?: readonly string[]
  /** `args` grants full access; its session mode can equal another mode's. */
  fullAccessAtLaunch?: true
  /** The modes govern only some requests; under full access Orca answers the rest itself. */
  fullAccessAnswersRequests?: true
  /** A reopen reports the mode the session enforces, so a matching mode is not written again. */
  reopenReportsEnforcedMode?: true
  /** Refuse `auto` with `autoPermissionUnavailable` when the session selector omits it. */
  checkAutoOffered?: true
}

export function acpChatLaunchPolicy(
  spec: AcpLaunchSpec,
  mode: AgentChatPermissionChoice | undefined,
  interactive: boolean
): { spec: AcpLaunchSpec; args: readonly string[] } {
  const config = spec.permissionModeConfig
  if (!interactive && config?.readOnly) {
    return {
      spec: { ...spec, permissionModeConfig: { values: { ask: config.readOnly.mode } } },
      args: config.readOnly.args
    }
  }
  return { spec, args: interactive && mode === 'ask' ? (config?.interactiveAskArgs ?? []) : [] }
}

/** True when the session's permission selector lists choices and omits the requested Auto value. */
export function isAutoPermissionOmitted(
  options: readonly SessionConfigOption[],
  configId: string,
  requested: string
): boolean {
  const selector = options.find((option) => option.id === configId)
  const choices = selector?.type === 'select' ? acpSelectChoices(selector) : []
  return choices.length > 0 && !choices.some((item) => item.value === requested)
}

/** Some accounts or org policies omit Auto from the session's permission selector. */
export function assertAutoPermissionOffered(
  options: readonly SessionConfigOption[],
  configId: string,
  requested: string,
  agentName: string
): void {
  if (isAutoPermissionOmitted(options, configId, requested)) {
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

/** The arguments a full-access launch adds to the agent's plain ones. */
export function acpLaunchGrantArgs(spec: Pick<AcpLaunchSpec, 'args'>): string[] {
  const plain = new Set(spec.args({ fullAccess: false, pluginDirs: [] }))
  return spec.args({ fullAccess: true, pluginDirs: [] }).filter((arg) => !plain.has(arg))
}

/** Whether a non-selector agent can take `mode` live without restarting its process. */
export function acpNonSelectorModeTakesLive(
  session: { spec: Pick<AcpLaunchSpec, 'fullAccessEnv'>; launchArgsGrantFullAccess: boolean },
  mode: AgentChatPermissionChoice
): boolean {
  return (
    !session.launchArgsGrantFullAccess &&
    mode !== 'auto' &&
    (mode !== 'full-access' || !session.spec.fullAccessEnv)
  )
}

/** The session modes a live pick reads on a shared server that strips every launch grant: there Orca
 *  holds full access per chat, so a Full-access launch moves live to any mode. A launch short of Full
 *  access, whose picks could only loosen it, or a chat off such a server reads its own modes. */
export function acpSharedLivePermissionModes(
  session: {
    spec: Pick<AcpLaunchSpec, 'permissionModeConfig' | 'args' | 'fullAccessEnv' | 'sharedServer'>
    connection: { readonly shared?: true }
    launchArgsGrantFullAccess: boolean
  },
  mode: AgentChatPermissionChoice
): Readonly<Partial<Record<AgentChatPermissionMode, string>>> | undefined {
  const { spec } = session
  if (
    mode === 'own' ||
    !session.launchArgsGrantFullAccess ||
    !session.connection.shared ||
    !spec.permissionModeConfig?.fullAccessAtLaunch ||
    typeof spec.sharedServer !== 'object' ||
    spec.fullAccessEnv !== undefined
  ) {
    return undefined
  }
  const stripped = spec.sharedServer.stripArgs ?? []
  if (!acpLaunchGrantArgs(spec).every((arg) => stripped.includes(arg))) {
    return undefined
  }
  return acpLaunchPermissionModes(spec, mode === 'full-access')
}

/** A launch's permission facts: Orca's session modes, the starting choice, and whether the agent's
 *  own launch args or env hold full access, which only a restart can take away. */
export function acpLaunchPermission(
  spec: Pick<AcpLaunchSpec, 'permissionModeConfig' | 'args' | 'fullAccessEnv'>,
  fullAccess: boolean,
  permission: AgentChatPermissionChoice | undefined
) {
  return {
    permissionModes: acpLaunchPermissionModes(spec, fullAccess),
    permission: permission ?? 'ask',
    launchArgsGrantFullAccess:
      fullAccess && (acpLaunchGrantArgs(spec).length > 0 || spec.fullAccessEnv !== undefined)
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

/** Reconciles a version-gated permission selector against `initialize` and `configOptions`
 *  when pre-launch version probing was inconclusive or skipped for a kept agent. */
export function reconcileAcpHandshakePermissionMode(input: {
  spec: AcpLaunchSpec
  launchVersion: string | undefined
  agentVersion: string | undefined
  hasPermissionSelector: boolean
  wanted: AgentChatPermissionChoice | undefined
  kept: boolean
  allowAutoFallback?: boolean
  agentName: string
}): AcpLaunchSpec {
  const config = input.spec.permissionModeConfig
  const minimumVersion = config?.minimumVersion
  if (!minimumVersion) {
    return input.spec
  }
  const knownVersion =
    (input.launchVersion && isValidAppVersion(input.launchVersion) ? input.launchVersion : null) ??
    (input.agentVersion && isValidAppVersion(input.agentVersion) ? input.agentVersion : null)
  if (knownVersion !== null) {
    if (hasReachedAppVersion(knownVersion, minimumVersion)) {
      return input.spec
    }
    if (!input.kept && input.wanted === 'auto') {
      throw AgentCliInstallationError.tooOld(input.spec.agent, {
        version: knownVersion,
        minimumVersion
      })
    }
    return { ...input.spec, permissionModeConfig: undefined }
  }
  if (input.hasPermissionSelector) {
    return input.spec
  }
  if (!input.kept && input.wanted === 'auto' && !input.allowAutoFallback) {
    throw new AgentSessionAcquisitionRefusal(
      `${input.agentName} did not offer ${config.values.auto ?? 'auto'}`,
      'autoPermissionUnavailable'
    )
  }
  return { ...input.spec, permissionModeConfig: undefined }
}

/** Applies handshake permission reconciliation directly onto the live child and options state. */
export function reconcileAcpHandshakePermissionChild(input: {
  child: {
    spec: AcpLaunchSpec
    permissionModes: Readonly<Partial<Record<AgentChatPermissionMode, string>>> | undefined
    permission: AgentChatPermissionChoice
    autoUnavailableByPolicy?: boolean
  }
  options: {
    hasPermissionConfigOption: () => boolean
    applied: Map<string, string>
  }
  launchVersion: string | undefined
  agentVersion: string | undefined
  wanted: AgentChatPermissionChoice | undefined
  kept: boolean
  allowAutoFallback?: boolean
  agentName: string
}): { fellBackFromAuto: boolean } {
  const reconciled = reconcileAcpHandshakePermissionMode({
    spec: input.child.spec,
    launchVersion: input.launchVersion,
    agentVersion: input.agentVersion,
    hasPermissionSelector: input.options.hasPermissionConfigOption(),
    wanted: input.wanted,
    kept: input.kept,
    allowAutoFallback: input.allowAutoFallback,
    agentName: input.agentName
  })
  if (reconciled === input.child.spec) {
    return { fellBackFromAuto: false }
  }
  const fellBackFromAuto = !input.kept && input.wanted === 'auto'
  const knownVersion =
    (input.launchVersion && isValidAppVersion(input.launchVersion) ? input.launchVersion : null) ??
    (input.agentVersion && isValidAppVersion(input.agentVersion) ? input.agentVersion : null)
  const hadAutoMode = input.child.spec.permissionModeConfig?.values.auto !== undefined
  input.child.spec = reconciled
  input.child.permissionModes = undefined
  if (hadAutoMode && knownVersion === null && !input.options.hasPermissionConfigOption()) {
    input.child.autoUnavailableByPolicy = true
  }
  if (input.child.permission === 'auto') {
    input.child.permission = 'ask'
  }
  if (input.child.permission !== 'own') {
    input.options.applied.set(
      'permissionMode',
      input.child.permission === 'full-access' ? 'full-access' : 'ask'
    )
  }
  return { fellBackFromAuto }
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
