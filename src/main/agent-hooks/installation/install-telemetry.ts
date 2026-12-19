import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookConsentProfile,
  isKnownAgentHookAdmission,
  type AgentHookConsentGlobalSettings,
  type AgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import type {
  AgentHookConsentContext,
  AgentHookConsentInstallRow
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import {
  AGENT_HOOK_CONSENT_MAX_DURATION_MS,
  type AgentHookConsentErrorReason
} from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'
import { track } from '../../telemetry/client'
import { setAgentHookBirthProofObserver } from './agent-hook-birth-proof'

export type AgentHookConsentErrorStage = EventProps<'agent_hook_consent_error'>['stage']
type InstallFailureKind = NonNullable<EventProps<'agent_hook_install_failed'>['failure_kind']>

export function recordManagedHookInstallFailure(agent: HookInstallAgent, error: unknown): void {
  try {
    track('agent_hook_install_failed', {
      agent,
      error_message: errnoCodeOrUnknown(error)
    })
  } catch (telemetryError) {
    console.error('[agent-hooks] Failed to record install-failure telemetry:', telemetryError)
  }
}

const localConsentContext = (
  settings: AgentHookConsentGlobalSettings | null,
  active = AGENT_HOOK_CONSENT_ACTIVE
) => ({
  agent_hook_consent_rollout_v1: 'unassigned' as const,
  agent_hook_consent_active: isAgentHookConsentProfile(settings, active),
  host_kind: 'local' as const
})

function classifyConsentErrorReason(error: unknown): AgentHookConsentErrorReason {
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

function trackConsent<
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
      ...localConsentContext(settings, active),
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
    const base = localConsentContext(settings, active)
    const isFailure =
      thrownError !== undefined ||
      Boolean(row.failureKind) ||
      row.state === 'error' ||
      row.state === 'not_installed' ||
      (row.state === 'partial' && !row.managedHooksPresent)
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

/** Bind birth-proof and admission-read reporting after telemetry init without awaiting proof or replaying on later opt-in. */
export function initializeAgentHookConsentTelemetry(
  store: { getSettings: () => { agentHookAdmission?: unknown } },
  active = AGENT_HOOK_CONSENT_ACTIVE
): void {
  if (!active) {
    return
  }
  setAgentHookBirthProofObserver((obs) => {
    const ctx = localConsentContext(obs.settings, active)
    const duration_ms = Number.isFinite(obs.durationMs)
      ? Math.min(AGENT_HOOK_CONSENT_MAX_DURATION_MS, Math.max(0, Math.round(obs.durationMs)))
      : 0
    trackConsent('agent_hook_profile_checked', { ...ctx, ...obs.detail, duration_ms })
    if (obs.writeFailure) {
      trackConsent('agent_hook_consent_error', {
        ...ctx,
        stage: 'admission_write',
        reason: classifyConsentErrorReason(obs.writeFailure.error)
      })
    }
  })
  const reportReadError = (reason: AgentHookConsentErrorReason): void =>
    trackConsent('agent_hook_consent_error', {
      ...localConsentContext(null, active),
      stage: 'admission_read',
      reason
    })
  try {
    const raw = store.getSettings().agentHookAdmission
    if (raw !== undefined && !isKnownAgentHookAdmission(raw)) {
      reportReadError('invalid_data')
    }
  } catch (error) {
    reportReadError(classifyConsentErrorReason(error))
  }
}
