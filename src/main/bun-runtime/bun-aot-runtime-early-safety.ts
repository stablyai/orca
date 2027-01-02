import {
  evaluateBunAotRolloutDecision,
  type BunAotRolloutDecision,
  type BunAotRolloutPolicy
} from '#shared/runtime/bun-aot-rollout-policy'
import {
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  getInstalledBunAotRuntimePath,
  setInstalledBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { readInstallId } from '../telemetry/install-id'
import {
  releaseAssetPolicyChannelForAppVersion,
  type ReleaseAssetPolicyChannel
} from '../remote-policies/release-asset-policy-live-update'
import { holdBunAotHelpersForFirstRunScan } from './bun-aot-first-run-scan'
import {
  initializeInstalledBunAotRuntime,
  writeBunAotDisabledAfterFailureMarker,
  type BunAotBootInitResult
} from './bun-aot-runtime-boot'
import {
  bunAotRolloutBucket,
  getActiveBunAotRolloutPolicy,
  onBunAotRolloutPolicyUpdated,
  readCachedBunAotRolloutPolicy
} from './bun-aot-rollout-policy-live-update'
import { resolveBunAotRolloutPlatform } from './bun-aot-rollout-platform'
import {
  resolveBunAotTarget,
  revokeAllBunAotCliMarkers,
  syncBunAotCliMarker,
  type BunAotCliRevokeScope
} from './bun-aot-runtime-download'
import { setBunAotHealthEnrollment } from './bun-aot-runtime-health'
import { bindBunAotCircuitBreakerObservers, BunAotCircuitBreaker } from './bun-aot-circuit-breaker'
import { hasUnprovenStart } from './bun-aot-slow-start'
import { setInstalledLinuxPackageType } from './installed-daemon-helper'
import {
  prepareStagedBunAotHelpers,
  startStagedBunAotHelperPolicyLiveUpdates
} from './bun-aot-staged-rollout'
import { startDaemonJitDelivery } from './daemon-jit-delivery'
import { startLinuxServerSelection } from './linux-server-selection'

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
    platform: resolveBunAotRolloutPlatform(target.platform),
    optIn: settings.experimentalBunAotRuntime === true,
    optOut: settings.experimentalBunAotRuntimeOptOut === true,
    bucket: bunAotRolloutBucket(readInstallId(store)),
    policy
  })
}

export function shouldReadBunAotAtBoot(options: {
  store: Store
  appVersion: string
  isPackaged: boolean
}): boolean {
  if (process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] === '1' || resolveBunAotTarget() === null) {
    return false
  }
  const settings = options.store.getSettings()
  if (settings.experimentalBunAotRuntimeOptOut === true) {
    return false
  }
  if (settings.experimentalBunAotRuntime === true) {
    return true
  }
  if (!options.isPackaged) {
    return false
  }
  const channel = releaseAssetPolicyChannelForAppVersion(options.appVersion)
  return channel !== null && settings.bunAotRolloutEnrolledChannels?.[channel] === true
}

export function syncStoreBunAotRolloutEnrolled(
  store: Store,
  appVersion: string,
  enrolledByRollout: boolean
): void {
  const channel = releaseAssetPolicyChannelForAppVersion(appVersion)
  if (!channel) {
    return
  }
  const existing = store.getSettings().bunAotRolloutEnrolledChannels
  if ((existing?.[channel] === true) === enrolledByRollout) {
    return
  }
  store.updateSettings({
    bunAotRolloutEnrolledChannels: {
      ...existing,
      [channel]: enrolledByRollout
    }
  })
}

export function disableBunAotForFutureSpawns(): void {
  setInstalledBunAotRuntimePath(null)
  setBunAotHealthEnrollment(undefined)
}

export type EarlyBunAotSafetyState = {
  disabledAfterFailure: boolean
  failureMarkerChecked: boolean
  pendingFailureMarkerCheck: Promise<void> | null
  installCancelEpoch: number
  breaker: BunAotCircuitBreaker
  pendingAutoDisabledReason: string | null
  unsubscribeEarlyPolicy: (() => void) | null
}

export function createInitialEarlyBunAotSafetyState(): EarlyBunAotSafetyState {
  return {
    disabledAfterFailure: false,
    failureMarkerChecked: false,
    pendingFailureMarkerCheck: null,
    installCancelEpoch: 0,
    breaker: new BunAotCircuitBreaker(),
    pendingAutoDisabledReason: null,
    unsubscribeEarlyPolicy: null
  }
}

const DISABLED_POLICY_STARTUP_DELAY_MS = 15_000

/** Starts Bun AOT policy live updates immediately for active/enrolled profiles, or defers past startup when off. */
export function scheduleBunAotPolicyLiveUpdates(options: {
  store: Store
  appVersion: string
  isPackaged: boolean
  onWillQuit: (cleanup: () => void) => void
}): void {
  if (!options.isPackaged) {
    return
  }
  const start = (): void => {
    void import('./bun-aot-rollout-policy-live-update')
      .then(({ startBunAotPolicyLiveUpdates }) => startBunAotPolicyLiveUpdates())
      .catch(() => {})
    startStagedBunAotHelperPolicyLiveUpdates()
    startDaemonJitDelivery()
  }
  if (shouldReadBunAotAtBoot(options)) {
    start()
    return
  }
  const timer = setTimeout(start, DISABLED_POLICY_STARTUP_DELAY_MS)
  timer.unref?.()
  options.onWillQuit(() => clearTimeout(timer))
}

export const EMPTY_BUN_AOT_BOOT_OUTCOME: PreparedBunAotBootOutcome = {
  boot: { active: false, bundled: false, disabledAfterFailure: false },
  decision: { enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: false }
}

export type PreparedBunAotBootOutcome = {
  boot: BunAotBootInitResult
  decision: BunAotRolloutDecision
}

export async function runBunAotBootPreparation(options: {
  state: EarlyBunAotSafetyState
  store: Store
  userDataPath: string
  appVersion: string
  resourcesPath: string | undefined
  isPackaged: boolean
  linuxPackageType: Promise<string>
}): Promise<PreparedBunAotBootOutcome> {
  const { state, store, userDataPath, appVersion, resourcesPath, isPackaged } = options
  const policy = isPackaged
    ? await readCachedBunAotRolloutPolicy(userDataPath, appVersion).catch(() => null)
    : null
  const decision = evaluateStoreBunAotRollout(store, policy)
  startLinuxServerSelection({
    store,
    userDataPath,
    appVersion,
    isAdmittedByRollout: () =>
      evaluateStoreBunAotRollout(store, getActiveBunAotRolloutPolicy(userDataPath, appVersion))
        .enabled
  })
  const enrollment = decision.enrollment === 'off' ? undefined : decision.enrollment
  const boot = await initializeInstalledBunAotRuntime({
    enabled: decision.enabled,
    userDataPath,
    appVersion,
    resourcesPath,
    enrollment,
    trackBoot: false
  }).catch((): BunAotBootInitResult => ({
    active: false,
    bundled: false,
    disabledAfterFailure: false
  }))
  state.failureMarkerChecked =
    decision.enabled && process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] !== '1'
  state.disabledAfterFailure = boot.disabledAfterFailure
  if (boot.disabledAfterFailure) {
    state.breaker.trip()
  }
  if (decision.enrollment !== 'off') {
    setInstalledLinuxPackageType(await options.linuxPackageType)
    await prepareStagedBunAotHelpers({
      userDataPath,
      appVersion,
      resourcesPath,
      isPackaged,
      enrollment: decision.enrollment,
      bucket: bunAotRolloutBucket(readInstallId(store)),
      isOptedOut: () => store.getSettings().experimentalBunAotRuntimeOptOut === true
    }).catch(() => {})
  }
  if (policy?.killSwitch === true) {
    const policyChannel = releaseAssetPolicyChannelForAppVersion(appVersion) ?? undefined
    void revokeAllBunAotCliMarkers(userDataPath, policyChannel)
  }
  const binaryPath = getInstalledBunAotRuntimePath()
  if (binaryPath) {
    await holdBunAotHelpersForFirstRunScan(userDataPath, binaryPath)
  }
  if (boot.active) {
    installEarlyBunAotSafetyHooks(state, userDataPath, appVersion)
  }
  return { boot, decision }
}

export function resolveBunAotCliRevokeScope(options: {
  store: Store
  userDataPath: string
  appVersion: string
  policyChannel: ReleaseAssetPolicyChannel | undefined
}): BunAotCliRevokeScope {
  if (options.store.getSettings().experimentalBunAotRuntimeOptOut === true) {
    return 'all'
  }
  const rolloutDecision = evaluateStoreBunAotRollout(
    options.store,
    getActiveBunAotRolloutPolicy(options.userDataPath, options.appVersion)
  )
  return rolloutDecision.enabled ? 'version' : (options.policyChannel ?? 'version')
}

/** Installs kill-switch and circuit-breaker hooks immediately on boot before core composition spawns helpers. */
function installEarlyBunAotSafetyHooks(
  state: EarlyBunAotSafetyState,
  userDataPath: string,
  appVersion: string
): void {
  const policyChannel = releaseAssetPolicyChannelForAppVersion(appVersion) ?? undefined
  state.unsubscribeEarlyPolicy = onBunAotRolloutPolicyUpdated((livePolicy) => {
    if (livePolicy.killSwitch === true) {
      disableBunAotForFutureSpawns()
      void revokeAllBunAotCliMarkers(userDataPath, policyChannel)
    }
  })
  void hasUnprovenStart(userDataPath, appVersion, 'scanner').then((unproven) => {
    if (unproven) {
      state.breaker.noteUnprovenScannerStart()
    }
  })
  bindBunAotCircuitBreakerObservers({
    breaker: state.breaker,
    userDataPath,
    appVersion,
    isActive: () => !state.disabledAfterFailure,
    onTrip: (reason) => {
      state.disabledAfterFailure = true
      state.pendingAutoDisabledReason = reason
      disableBunAotForFutureSpawns()
      void writeBunAotDisabledAfterFailureMarker(userDataPath, appVersion, reason)
      void syncBunAotCliMarker({ userDataPath, appVersion, enabled: false, binaryPresent: false })
    }
  })
  if (getActiveBunAotRolloutPolicy(userDataPath, appVersion)?.killSwitch === true) {
    disableBunAotForFutureSpawns()
    void revokeAllBunAotCliMarkers(userDataPath, policyChannel)
  }
}
