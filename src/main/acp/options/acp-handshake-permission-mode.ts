import {
  accessRank,
  isAgentChatPermissionMode,
  type AgentChatPermissionChoice,
  type AgentChatPermissionMode
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  assertAutoPermissionOffered,
  isAutoPermissionOmitted,
  reconcileAcpHandshakePermissionChild
} from '../launch/acp-launch-permission-modes'
import { acpAdoptedEnforcedMode, setAcpAdoptedEnforcedMode } from './acp-adopted-permission-mode'
import {
  acpRunningPermission,
  isAcpPermissionModeBusy,
  syncDeferredAcpCommandPermission,
  type LivePermissionSession
} from './acp-live-permission-mode'

export type AcpAdoptedPermissionMismatch = {
  wanted: AgentChatPermissionMode
  enforced: AgentChatPermissionMode
  save: boolean
}

export type AcpHandshakePermissionResult = {
  deferred?: AgentChatPermissionMode
  fellBackFromAuto?: true
  adoptedPermission?: AcpAdoptedPermissionMismatch
}

export function reportedPermission(
  child: Pick<LivePermissionSession, 'options' | 'permissionModes'>
) {
  const reported = child.options.reportedPermissionMode(child.permissionModes)
  return isAgentChatPermissionMode(reported) ? reported : null
}

/** Applies the chat's permission mode during session handshake. */
export async function applyAcpHandshakePermissionMode(input: {
  child: Pick<LivePermissionSession, 'spec' | 'permissionModes' | 'permission' | 'options'> & {
    autoUnavailableByPolicy?: boolean
  }
  connection: Pick<LivePermissionSession['connection'], 'kept' | 'setConfigOption'>
  options: LivePermissionSession['options']
  agentName: string
  reopen: boolean
  /** Resumed an external CLI conversation the agent's own ACP did not create. */
  adopted?: boolean
  wanted: AgentChatPermissionChoice | undefined
  allowAutoFallback?: boolean
  launchVersion?: string
  agentVersion?: string
  assertStarting: () => void
}): Promise<AcpHandshakePermissionResult> {
  const { child, connection, options, agentName, reopen, assertStarting } = input
  const reconciled = reconcileAcpHandshakePermissionChild({
    child,
    options,
    launchVersion: input.launchVersion,
    agentVersion: input.agentVersion,
    wanted: input.wanted,
    kept: Boolean(connection.kept),
    allowAutoFallback: input.allowAutoFallback,
    agentName
  })
  let fellBackFromAuto = reconciled.fellBackFromAuto
  const outcome = (
    deferred?: AgentChatPermissionMode,
    adoptedPermission?: AcpAdoptedPermissionMismatch
  ): AcpHandshakePermissionResult => ({
    ...(deferred ? { deferred } : {}),
    ...(fellBackFromAuto ? { fellBackFromAuto: true } : {}),
    ...(adoptedPermission ? { adoptedPermission } : {})
  })
  const mode = child.spec.permissionModeConfig
  if (!mode || input.wanted === 'own') {
    return outcome()
  }
  let wanted: AgentChatPermissionMode = input.wanted ?? 'ask'
  // An adopted CLI session's agent refuses every mode write, so it keeps the mode it reports.
  // Never raise Orca's own command approval above the chat's saved pick.
  const enforced =
    reopen && input.adopted && mode.adoptedKeepsEnforcedMode === true
      ? reportedPermission(child)
      : null
  if (enforced !== null) {
    setAcpAdoptedEnforcedMode(child, enforced)
    const save = accessRank(wanted) >= accessRank(enforced)
    child.permission = save ? enforced : wanted
    return outcome(
      undefined,
      enforced === wanted ? undefined : { wanted, enforced, save: save && enforced !== wanted }
    )
  }
  // A kept agent runs with the mode it had; a mid-turn change could be refused and end it.
  if (connection.kept) {
    return outcome()
  }
  let requested = child.permissionModes?.[wanted]
  if (requested === undefined) {
    throw new Error(`${agentName} on this host cannot run in the ${wanted} permission mode`)
  }
  const configId = options.permissionConfigId()
  if (mode.checkAutoOffered && wanted === 'auto') {
    if (
      input.allowAutoFallback &&
      isAutoPermissionOmitted(options.configOptions, configId, requested) &&
      child.permissionModes?.ask !== undefined
    ) {
      wanted = 'ask'
      requested = child.permissionModes.ask
      child.permission = 'ask'
      fellBackFromAuto = true
    } else {
      assertAutoPermissionOffered(options.configOptions, configId, requested, agentName)
    }
  }
  const current = (configOptions: typeof options.configOptions) =>
    configOptions.find((option) => option.id === configId)?.currentValue
  // A reopen already enforcing the mode needs no write, which an agent mid-turn can refuse.
  if (
    reopen &&
    mode.reopenReportsEnforcedMode === true &&
    current(options.configOptions) === requested
  ) {
    return outcome()
  }
  try {
    await connection.setConfigOption(configId, requested, undefined, ({ configOptions }) => {
      assertStarting()
      if (current(configOptions) !== requested) {
        throw new Error('Permission mode could not be confirmed')
      }
      options.adoptConfigOptions(configOptions)
    })
  } catch (error) {
    assertStarting()
    if (
      !reopen ||
      mode.reopenReportsEnforcedMode !== true ||
      !isAcpPermissionModeBusy(child, error)
    ) {
      throw error
    }
    syncDeferredAcpCommandPermission(child, wanted, reportedPermission(child))
    return outcome(wanted)
  }
  assertStarting()
  return outcome()
}

/** Whether `session` keeps `mode` without a write: it runs `mode`, or an adopted agent still enforces
 *  a mode at least as strict, so a write could only be refused. */
export function acpPermissionModeSettled(
  session: Pick<LivePermissionSession, 'spec' | 'options' | 'permissionModes' | 'permission'>,
  mode: AgentChatPermissionChoice
): boolean {
  const running = acpRunningPermission(session)
  if (running === mode) {
    return true
  }
  const enforced = acpAdoptedEnforcedMode(session)
  // An adopted CLI session refuses every mode write, so another pick cannot move it live.
  return enforced !== undefined && mode !== 'own'
}
