import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookConsentProfile,
  isKnownAgentHookAdmission,
  type AgentHookConsentGlobalSettings
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import {
  AGENT_HOOK_CONSENT_MAX_DURATION_MS,
  type AgentHookConsentErrorReason
} from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import type { EventProps } from '../../../shared/telemetry/telemetry-event-classification'
import { track } from '../../telemetry/client'
import { setAgentHookBirthProofObserver } from './agent-hook-birth-proof'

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

const localConsentContext = (settings: AgentHookConsentGlobalSettings | null) => ({
  agent_hook_consent_rollout_v1: 'unassigned' as const,
  agent_hook_consent_active: isAgentHookConsentProfile(settings, true),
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

function trackConsent<N extends 'agent_hook_profile_checked' | 'agent_hook_consent_error'>(
  name: N,
  props: EventProps<N>
): void {
  try {
    track(name, props)
  } catch (telemetryError) {
    console.warn(`[agent-hooks] Failed to record ${name} telemetry:`, telemetryError)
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
    const ctx = localConsentContext(obs.settings)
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
      ...localConsentContext(null),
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
