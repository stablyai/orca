import { AGENT_HOOK_BIRTH_ADMISSION } from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  agentHookConsentTelemetryContext,
  classifyAgentHookConsentErrorReason
} from '../../../shared/telemetry/agent-hook-consent-telemetry'
import type {
  AgentHookConsentErrorProps,
  AgentHookProfileCheckedProps
} from '../../../shared/telemetry/schemas/telemetry-agent-hook-consent-schemas'

export type AgentHookBirthProofObservation = {
  profileChecked: AgentHookProfileCheckedProps
  consentError?: AgentHookConsentErrorProps
}
export type AgentHookBirthProofObserver = (observation: AgentHookBirthProofObservation) => void
export type BirthProofCheckResult =
  | { footprint: 'absent'; cause: 'clean' }
  | { footprint: 'present'; cause: 'footprint_present' }
  | { footprint: 'unknown'; cause: 'home_unknown' | 'footprint_unknown' | 'timeout' | 'error' }

type DistributivePick<T, K extends keyof T> = T extends unknown ? Pick<T, K> : never
type ProfileCheckedDetail = DistributivePick<AgentHookProfileCheckedProps, 'outcome' | 'reason'>

let settledObservation: AgentHookBirthProofObservation | null = null
let observationConsumed = false
let registeredObserver: AgentHookBirthProofObserver | null = null

export function notifyBirthProofObserverSafely(
  observer: AgentHookBirthProofObserver,
  observation: AgentHookBirthProofObservation
): void {
  try {
    observer(observation)
  } catch (error) {
    console.warn('[agent-hooks] birth-proof observer failed:', error)
  }
}

export function publishBirthProofObservation(observation: AgentHookBirthProofObservation): void {
  // First settled outcome wins; a late read or retry cannot report again.
  if (observationConsumed || settledObservation !== null) {
    return
  }
  if (registeredObserver) {
    observationConsumed = true
    notifyBirthProofObserverSafely(registeredObserver, observation)
    return
  }
  settledObservation = observation
}

/** Consume an already-settled birth-proof observation once, or deliver the future one once on settlement. */
export function setAgentHookBirthProofObserver(observer: AgentHookBirthProofObserver | null): void {
  registeredObserver = observer
  if (!observer || observationConsumed || settledObservation === null) {
    return
  }
  const observation = settledObservation
  settledObservation = null
  observationConsumed = true
  notifyBirthProofObserverSafely(observer, observation)
}

export function resetBirthProofObservationStateForTests(): void {
  settledObservation = null
  observationConsumed = false
  registeredObserver = null
}

export function birthProofObservation(
  detail: ProfileCheckedDetail,
  durationMs: number,
  active: boolean,
  writeError?: unknown
): AgentHookBirthProofObservation {
  const ctx = agentHookConsentTelemetryContext(
    detail.outcome === 'new' ? { agentHookAdmission: AGENT_HOOK_BIRTH_ADMISSION } : null,
    'local',
    active
  )
  return {
    profileChecked: { ...ctx, ...detail, duration_ms: durationMs },
    ...(writeError !== undefined
      ? {
          consentError: {
            ...ctx,
            stage: 'admission_write',
            reason: classifyAgentHookConsentErrorReason(writeError)
          }
        }
      : {})
  }
}
