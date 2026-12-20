import {
  evaluateBunAotRolloutDecision,
  type BunAotRolloutDecision,
  type BunAotRolloutPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import { setInstalledBunAotRuntimePath } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { readInstallId } from '../telemetry/install-id'
import {
  bunAotRolloutBucket,
  getActiveBunAotRolloutPolicy,
  onBunAotRolloutPolicyUpdated
} from './bun-aot-rollout-policy-live-update'
import { writeBunAotDisabledAfterFailureMarker } from './bun-aot-runtime-boot'
import { resolveBunAotTarget } from './bun-aot-runtime-download'
import { setBunAotFallbackObserver, setBunAotHealthEnrollment } from './bun-aot-runtime-health'
import { FALLBACK_CIRCUIT_BREAKER_THRESHOLD } from './bun-aot-runtime-lifecycle'

export function evaluateStoreBunAotRollout(
  store: Store,
  policy: BunAotRolloutPolicy | null
): BunAotRolloutDecision {
  const target = resolveBunAotTarget()
  if (!target) {
    return { enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: false }
  }
  const settings = store.getSettings()
  return evaluateBunAotRolloutDecision({
    platform: target.platform,
    optIn: settings.experimentalBunAotRuntime === true,
    optOut: settings.experimentalBunAotRuntimeOptOut === true,
    bucket: bunAotRolloutBucket(readInstallId(store)),
    policy
  })
}

export function disableBunAotForFutureSpawns(): void {
  setInstalledBunAotRuntimePath(null)
  setBunAotHealthEnrollment(undefined)
}

export type EarlyBunAotSafetyState = {
  disabledAfterFailure: boolean
  earlyFallbackCount: number
  pendingAutoDisabledReason: string | null
  unsubscribeEarlyPolicy: (() => void) | null
}

/** Installs kill-switch and circuit-breaker hooks immediately on boot before core composition spawns helpers. */
export function installEarlyBunAotSafetyHooks(
  state: EarlyBunAotSafetyState,
  userDataPath: string,
  appVersion: string
): void {
  state.unsubscribeEarlyPolicy = onBunAotRolloutPolicyUpdated((livePolicy) => {
    if (livePolicy.killSwitch === true) {
      disableBunAotForFutureSpawns()
    }
  })
  setBunAotFallbackObserver((childRole, fallbackReason) => {
    if (state.disabledAfterFailure) {
      return
    }
    state.earlyFallbackCount += 1
    if (childRole !== 'daemon' && state.earlyFallbackCount < FALLBACK_CIRCUIT_BREAKER_THRESHOLD) {
      return
    }
    state.disabledAfterFailure = true
    const reason = `${childRole}_${fallbackReason}`
    state.pendingAutoDisabledReason = reason
    disableBunAotForFutureSpawns()
    void writeBunAotDisabledAfterFailureMarker(userDataPath, appVersion, reason)
  })
  if (getActiveBunAotRolloutPolicy(userDataPath, appVersion)?.killSwitch === true) {
    disableBunAotForFutureSpawns()
  }
}
