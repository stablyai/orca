import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookConsentProfile,
  isAgentHookInstallFailure,
  readAgentHookRolloutV1,
  type AgentHookConsentGlobalSettings,
  type AgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookConsentContext,
  AgentHookConsentInstallRow
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import type { AgentHookConsentErrorReason } from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'
import { track } from '../../telemetry/client'

export type AgentHookConsentErrorStage = EventProps<'agent_hook_consent_error'>['stage']
type InstallFailureKind = NonNullable<EventProps<'agent_hook_install_failed'>['failure_kind']>

export const localConsentContext = (settings: AgentHookConsentGlobalSettings | null) => ({
  agent_hook_consent_rollout_v1: readAgentHookRolloutV1(settings),
  agent_hook_consent_active: isAgentHookConsentProfile(settings, true),
  host_kind: 'local' as const
})

export function classifyConsentErrorReason(error: unknown): AgentHookConsentErrorReason {
  try {
    return classifyInspectableError(error)
  } catch {
    return 'unknown'
  }
}

function classifyInspectableError(error: unknown): AgentHookConsentErrorReason {
  const code = errnoCodeOrUnknown(error)
  if (code === 'unknown') {
    if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
      return 'timeout'
    }
    return error instanceof SyntaxError ? 'invalid_data' : 'unknown'
  }
  return code === 'ETIMEDOUT'
    ? 'timeout'
    : /^E(ACCES|PERM|ROFS)$/.test(code)
      ? 'permission'
      : /^E(CONNREFUSED|CONNRESET|PIPE|NOTCONN|HOSTUNREACH|NETUNREACH)$/.test(code)
        ? 'disconnected'
        : /^E(NOSYS|NOTSUP|OPNOTSUPP)$/.test(code)
          ? 'unsupported'
          : /^E(AGAIN|BUSY|MFILE|NFILE|NOMEM)$/.test(code)
            ? 'unavailable'
            : 'io'
}

export function trackConsent<
  N extends
    | 'agent_hook_profile_checked'
    | 'agent_hook_consent_error'
    | 'agent_hook_install_result'
    | 'agent_hook_install_failed'
>(name: N, props: EventProps<N>): void {
  try {
    track(name, props)
  } catch (telemetryError) {
    console.warn(`[agent-hooks] Failed to record ${name} telemetry:`, telemetryError)
  }
}

export function recordAgentHookConsentError(
  settings: AgentHookConsentGlobalSettings | null,
  stage: AgentHookConsentErrorStage,
  error: unknown,
  options: {
    active?: boolean
    reason?: AgentHookConsentErrorReason
    agent?: AgentHookConsentTarget
    context?: Pick<AgentHookConsentContext, 'surface' | 'launchSource'>
  } = {}
): void {
  const active = options.active ?? AGENT_HOOK_CONSENT_ACTIVE
  if (!active) {
    return
  }
  try {
    trackConsent('agent_hook_consent_error', {
      ...localConsentContext(settings),
      stage,
      reason: options.reason ?? classifyConsentErrorReason(error),
      ...(options.agent ? { agent: options.agent } : {}),
      ...(options.context
        ? { surface: options.context.surface, launch_source: options.context.launchSource }
        : {})
    })
  } catch (telemetryError) {
    console.warn('[agent-hooks] Failed to record agent_hook_consent_error:', telemetryError)
  }
}

function classifyInstallFailureKind(
  row: AgentHookConsentInstallRow,
  thrownError: unknown
): InstallFailureKind {
  if (row.failureKind) {
    return row.failureKind
  }
  if (row.state === 'partial') {
    return 'partial'
  }
  if (row.state === 'not_installed') {
    return 'not_installed'
  }
  if (thrownError !== undefined) {
    const reason = classifyConsentErrorReason(thrownError)
    if (reason === 'permission' || reason === 'io' || reason === 'timeout') {
      return reason
    }
  }
  return 'unknown'
}

export function recordAgentHookConsentInstallOutcome(
  settings: AgentHookConsentGlobalSettings | null,
  row: AgentHookConsentInstallRow,
  thrownError: unknown,
  context: Pick<AgentHookConsentContext, 'surface' | 'launchSource'>,
  options: { active?: boolean } = {}
): void {
  const active = options.active ?? AGENT_HOOK_CONSENT_ACTIVE
  if (!active) {
    return
  }
  try {
    const base = localConsentContext(settings)
    const isFailure =
      thrownError !== undefined || row.state === 'not_installed' || isAgentHookInstallFailure(row)
    if (isFailure) {
      trackConsent('agent_hook_install_failed', {
        ...base,
        agent: row.agent,
        error_message: errnoCodeOrUnknown(thrownError),
        failure_kind: classifyInstallFailureKind(row, thrownError)
      })
      return
    }
    if (row.state === 'skipped') {
      trackConsent('agent_hook_install_result', {
        ...base,
        agent: row.agent,
        launch_source: context.launchSource,
        surface: context.surface,
        result: 'skipped',
        skip_reason: row.skipReason ?? 'unknown'
      })
      return
    }
    trackConsent('agent_hook_install_result', {
      ...base,
      agent: row.agent,
      launch_source: context.launchSource,
      surface: context.surface,
      result: 'installed',
      state: row.state === 'partial' ? 'partial' : 'installed'
    })
  } catch (telemetryError) {
    console.warn('[agent-hooks] Failed to record agent_hook_install_result:', telemetryError)
  }
}
