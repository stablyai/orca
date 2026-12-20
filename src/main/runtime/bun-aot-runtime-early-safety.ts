import {
  evaluateBunAotRolloutDecision,
  type BunAotRolloutDecision,
  type BunAotRolloutPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import {
  ORCA_DISABLE_BUN_AOT_RUNTIME_ENV,
  setInstalledBunAotRuntimePath
} from '../../shared/runtime/desktop-bun-aot-runtime'
import { unrefTimer } from '../../shared/timers/unref-timer'
import type { Store } from '../persistence/loading-store/store'
import { readInstallId } from '../telemetry/install-id'
import {
  releaseAssetPolicyChannelForAppVersion,
  type ReleaseAssetPolicyChannel
} from '../remote-policies/release-asset-policy-live-update'
import {
  hasBunAotDisabledAfterFailureMarker,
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
import {
  resolveBunAotTarget,
  revokeAllBunAotCliMarkers,
  syncBunAotCliMarker,
  type BunAotCliRevokeScope
} from './bun-aot-runtime-download'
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
  earlyFallbackCount: number
  pendingAutoDisabledReason: string | null
  unsubscribeEarlyPolicy: (() => void) | null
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
}): Promise<PreparedBunAotBootOutcome> {
  const { state, store, userDataPath, appVersion, resourcesPath, isPackaged } = options
  const policy = isPackaged
    ? await readCachedBunAotRolloutPolicy(userDataPath, appVersion).catch(() => null)
    : null
  const decision = evaluateStoreBunAotRollout(store, policy)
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
  if (policy?.killSwitch === true) {
    const policyChannel = releaseAssetPolicyChannelForAppVersion(appVersion) ?? undefined
    void revokeAllBunAotCliMarkers(userDataPath, policyChannel)
  }
  if (boot.active) {
    installEarlyBunAotSafetyHooks(state, userDataPath, appVersion)
  }
  return { boot, decision }
}

/** Lazily checks a per-version failure marker when live rollout flips on mid-session after a zero-I/O boot. */
export function verifyFailureMarkerBeforeLiveEnable(options: {
  state: EarlyBunAotSafetyState
  userDataPath: string
  appVersion: string
  isAlive: () => boolean
  isEnabled: () => boolean
  onMarkerFound: () => void
  onClearToEnable: () => void
}): void {
  const { state, userDataPath, appVersion, isAlive, isEnabled, onMarkerFound, onClearToEnable } =
    options
  if (state.failureMarkerChecked) {
    onClearToEnable()
    return
  }
  void hasBunAotDisabledAfterFailureMarker(userDataPath, appVersion)
    .then((hasMarker) => {
      if (!isAlive() || state.failureMarkerChecked) {
        return
      }
      state.failureMarkerChecked = true
      if (hasMarker) {
        state.disabledAfterFailure = true
        onMarkerFound()
        return
      }
      if (isEnabled()) {
        onClearToEnable()
      }
    })
    .catch(() => {})
}

export function applyBunAotLivePolicyUpdate(options: {
  policy: BunAotRolloutPolicy
  store: Store
  state: EarlyBunAotSafetyState
  userDataPath: string
  appVersion: string
  policyChannel: ReleaseAssetPolicyChannel | undefined
  isAlive: () => boolean
  isEnabled: () => boolean
  syncMarker: (knownBinaryPresent?: boolean) => Promise<void>
  handleKillSwitch: () => void
  tripCircuitBreaker: () => void
  scheduleSelfHealIfNeeded: () => void
  cancelAutoWork: () => void
  revokeCliMarkers: (channel?: ReleaseAssetPolicyChannel) => void
  notifyRolloutStateChanged: () => void
}): void {
  const nextDecision = evaluateStoreBunAotRollout(options.store, options.policy)
  syncStoreBunAotRolloutEnrolled(options.store, options.appVersion, nextDecision.enrolledByRollout)
  if (options.policy.killSwitch === true) {
    disableBunAotForFutureSpawns()
    options.handleKillSwitch()
    void options.syncMarker(false)
  } else if (options.isEnabled()) {
    verifyFailureMarkerBeforeLiveEnable({
      state: options.state,
      userDataPath: options.userDataPath,
      appVersion: options.appVersion,
      isAlive: options.isAlive,
      isEnabled: options.isEnabled,
      onMarkerFound: () => {
        options.tripCircuitBreaker()
        void options.syncMarker(false)
        options.notifyRolloutStateChanged()
      },
      onClearToEnable: () => {
        void options.syncMarker()
        options.scheduleSelfHealIfNeeded()
      }
    })
  } else {
    options.cancelAutoWork()
    if (!nextDecision.enabled) {
      options.revokeCliMarkers(options.policyChannel)
    }
    void options.syncMarker(false)
  }
  options.notifyRolloutStateChanged()
}

const IDLE_HOUSEKEEPING_DELAY_MS = 15_000

/** Runs boot housekeeping immediately when Bun was checked/active, or defers past startup when off. */
export function startBunAotBootHousekeeping(options: {
  immediate: boolean
  bootActive: boolean
  disabledAfterFailure: boolean
  isEnabled: () => boolean
  syncMarker: (knownBinaryPresent?: boolean) => Promise<void>
  onBootInitialized: (binaryPresent: boolean) => void
}): () => void {
  if (options.immediate) {
    void options.syncMarker(options.bootActive && !options.disabledAfterFailure)
    options.onBootInitialized(options.bootActive)
    return () => {}
  }
  const timer = setTimeout(() => {
    if (!options.isEnabled()) {
      void options.syncMarker(false)
    }
    options.onBootInitialized(false)
  }, IDLE_HOUSEKEEPING_DELAY_MS)
  unrefTimer(timer)
  return () => clearTimeout(timer)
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
export function installEarlyBunAotSafetyHooks(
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
    void syncBunAotCliMarker({ userDataPath, appVersion, enabled: false, binaryPresent: false })
  })
  if (getActiveBunAotRolloutPolicy(userDataPath, appVersion)?.killSwitch === true) {
    disableBunAotForFutureSpawns()
    void revokeAllBunAotCliMarkers(userDataPath, policyChannel)
  }
}
