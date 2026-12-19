import { AGENT_HOOK_CONSENT_ACTIVE } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { errnoCodeOrUnknown } from '../../../shared/errors/errno-code'
import {
  agentHookConsentTelemetryContext,
  classifyAgentHookConsentErrorReason,
  classifyAgentHookInstallFailureKind,
  isKnownStoredAgentHookAdmission
} from '../../../shared/telemetry/agent-hook-consent-telemetry'
import type {
  AgentHookConsentErrorProps,
  AgentHookConsentLaunchSource,
  AgentHookConsentSurface,
  AgentHookConsentTelemetryAgent,
  AgentHookConsentTelemetryContext,
  AgentHookInstallFailureTelemetryKind
} from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'
import { track } from '../../telemetry/client'
import {
  setAgentHookBirthProofObserver,
  type AgentHookBirthProofObservation
} from './agent-hook-birth-proof'

export type RecordManagedHookInstallFailureOptions = {
  active?: boolean
  context?: AgentHookConsentTelemetryContext
  failureKind?: AgentHookInstallFailureTelemetryKind
  launchSource?: AgentHookConsentLaunchSource
  surface?: AgentHookConsentSurface
}

export type ConsentAdmissionSettingsStore = {
  getSettings: () => { agentHookAdmission?: unknown }
}

export function recordManagedHookInstallFailure(
  agent: AgentHookConsentTelemetryAgent,
  error: unknown,
  options?: RecordManagedHookInstallFailureOptions
): void {
  try {
    const errorMessage = errnoCodeOrUnknown(error)
    if (!(options?.active ?? AGENT_HOOK_CONSENT_ACTIVE)) {
      track('agent_hook_install_failed', { agent, error_message: errorMessage })
      return
    }
    const context = options?.context
    const failureKind =
      options?.failureKind ?? (context ? classifyAgentHookInstallFailureKind(error) : undefined)
    track('agent_hook_install_failed', {
      agent,
      error_message: errorMessage,
      ...context,
      ...(failureKind !== undefined ? { failure_kind: failureKind } : {}),
      ...(options?.launchSource !== undefined ? { launch_source: options.launchSource } : {}),
      ...(options?.surface !== undefined ? { surface: options.surface } : {})
    })
  } catch (telemetryError) {
    console.error('[agent-hooks] Failed to record install-failure telemetry:', telemetryError)
  }
}

export function recordAgentHookConsentError(
  props: AgentHookConsentErrorProps,
  active = AGENT_HOOK_CONSENT_ACTIVE
): boolean {
  if (!active) {
    return false
  }
  try {
    return track('agent_hook_consent_error', props)
  } catch (telemetryError) {
    console.warn('[agent-hooks] Failed to record consent-error telemetry:', telemetryError)
    return false
  }
}

export function reportAgentHookBirthProofObservation(
  observation: AgentHookBirthProofObservation
): void {
  try {
    track('agent_hook_profile_checked', observation.profileChecked)
    if (observation.consentError) {
      track('agent_hook_consent_error', observation.consentError)
    }
  } catch (telemetryError) {
    console.warn('[agent-hooks] Failed to record birth-proof telemetry:', telemetryError)
  }
}

export function reportMalformedStoredAgentHookAdmission(
  store: ConsentAdmissionSettingsStore,
  active = AGENT_HOOK_CONSENT_ACTIVE
): void {
  if (!active) {
    return
  }
  const ctx = agentHookConsentTelemetryContext(null, 'local', active)
  let rawAdmission: unknown
  try {
    rawAdmission = store.getSettings().agentHookAdmission
  } catch (error) {
    recordAgentHookConsentError(
      { ...ctx, stage: 'admission_read', reason: classifyAgentHookConsentErrorReason(error) },
      active
    )
    return
  }
  if (rawAdmission !== undefined && !isKnownStoredAgentHookAdmission(rawAdmission)) {
    recordAgentHookConsentError({ ...ctx, stage: 'admission_read', reason: 'invalid_data' }, active)
  }
}

/** Bind birth-proof and admission-read reporting after telemetry init without awaiting proof or replaying on later opt-in. */
export function initializeAgentHookConsentTelemetry(
  store: ConsentAdmissionSettingsStore,
  active = AGENT_HOOK_CONSENT_ACTIVE
): void {
  if (!active) {
    return
  }
  setAgentHookBirthProofObserver(reportAgentHookBirthProofObservation)
  reportMalformedStoredAgentHookAdmission(store, active)
}
