import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isKnownAgentHookAdmission
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import {
  AGENT_HOOK_CONSENT_MAX_DURATION_MS,
  type AgentHookConsentErrorReason
} from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import type { HookInstallAgent } from '../../../shared/telemetry/schemas/telemetry-daemon-event-schemas'
import { track } from '../../telemetry/client'
import { setAgentHookBirthProofObserver } from './agent-hook-birth-proof'
import {
  classifyConsentErrorReason,
  localConsentContext,
  trackConsent
} from './agent-hook-consent-telemetry'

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
