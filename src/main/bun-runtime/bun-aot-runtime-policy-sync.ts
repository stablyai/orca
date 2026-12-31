import { setTimeout as delay } from 'node:timers/promises'
import type { BunAotRolloutPolicy } from '#shared/runtime/bun-aot-rollout-policy'
import type { BunAotRuntimeStatus } from '#shared/runtime/bun-aot-runtime-contract'
import { unrefTimer } from '#shared/timers/unref-timer'
import type { Store } from '../persistence/loading-store/store'
import type { ReleaseAssetPolicyChannel } from '../remote-policies/release-asset-policy-live-update'
import {
  getActiveBunAotRolloutPolicy,
  readCachedBunAotRolloutPolicy
} from './bun-aot-rollout-policy-live-update'
import { hasBunAotDisabledAfterFailureMarker } from './bun-aot-runtime-boot'
import {
  disableBunAotForFutureSpawns,
  evaluateStoreBunAotRollout,
  syncStoreBunAotRolloutEnrolled,
  type EarlyBunAotSafetyState
} from './bun-aot-runtime-early-safety'
import type { createBunAotRuntimeLifecycleController } from './bun-aot-runtime-lifecycle'
import type { BunAotRuntimeManager } from './bun-aot-runtime-manager'
import { reportStagedBunAotHelperTrips } from './bun-aot-staged-rollout'
import { deliverDaemonJitNow } from './daemon-jit-delivery'

type LifecycleController = ReturnType<typeof createBunAotRuntimeLifecycleController>

function ensureFailureMarkerChecked(
  state: EarlyBunAotSafetyState,
  userDataPath: string,
  appVersion: string,
  isAlive: () => boolean
): Promise<void> {
  if (state.failureMarkerChecked) {
    return Promise.resolve()
  }
  if (!state.pendingFailureMarkerCheck) {
    const check = hasBunAotDisabledAfterFailureMarker(userDataPath, appVersion)
      .then((hasMarker) => {
        if (!isAlive() || state.failureMarkerChecked) {
          return
        }
        state.failureMarkerChecked = true
        if (hasMarker) {
          state.disabledAfterFailure = true
        }
      })
      .catch(() => {})
      .finally(() => {
        if (state.pendingFailureMarkerCheck === check) {
          state.pendingFailureMarkerCheck = null
        }
      })
    state.pendingFailureMarkerCheck = check
  }
  return state.pendingFailureMarkerCheck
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
  void ensureFailureMarkerChecked(state, userDataPath, appVersion, isAlive).then(() => {
    if (!isAlive() || !state.failureMarkerChecked) {
      return
    }
    if (state.disabledAfterFailure) {
      onMarkerFound()
    } else if (isEnabled()) {
      onClearToEnable()
    }
  })
}

export function applyBunAotLivePolicyUpdate(options: {
  policy: BunAotRolloutPolicy
  store: Store
  state: EarlyBunAotSafetyState
  lifecycle: LifecycleController
  manager: BunAotRuntimeManager
  userDataPath: string
  appVersion: string
  policyChannel: ReleaseAssetPolicyChannel | undefined
  isAlive: () => boolean
  isRolloutEnabled: () => boolean
  isEnabled: () => boolean
  syncMarker: (knownBinaryPresent?: boolean) => Promise<void>
}): void {
  const { lifecycle, manager } = options
  const nextDecision = evaluateStoreBunAotRollout(options.store, options.policy)
  syncStoreBunAotRolloutEnrolled(options.store, options.appVersion, nextDecision.enrolledByRollout)
  if (options.policy.killSwitch === true) {
    options.state.installCancelEpoch += 1
    disableBunAotForFutureSpawns()
    lifecycle.handleKillSwitch()
    void options.syncMarker(false)
    manager.notifyRolloutStateChanged()
    return
  }
  if (!options.state.disabledAfterFailure && options.isRolloutEnabled()) {
    verifyFailureMarkerBeforeLiveEnable({
      state: options.state,
      userDataPath: options.userDataPath,
      appVersion: options.appVersion,
      isAlive: options.isAlive,
      isEnabled: options.isEnabled,
      onMarkerFound: () => {
        lifecycle.tripCircuitBreaker()
        void options.syncMarker(false)
        manager.notifyRolloutStateChanged()
      },
      onClearToEnable: () => {
        void options.syncMarker()
        lifecycle.scheduleSelfHealIfNeeded()
        manager.notifyRolloutStateChanged()
      }
    })
    return
  }
  lifecycle.cancelPendingWork({ autoOnly: true })
  if (!nextDecision.enabled) {
    lifecycle.revokeCliMarkers(options.policyChannel)
  }
  void options.syncMarker(false)
  manager.notifyRolloutStateChanged()
}

export function createBunAotPolicyCacheHydrator(options: {
  isPackaged: boolean
  userDataPath: string
  appVersion: string
  isAlive: () => boolean
  onPolicy: (policy: BunAotRolloutPolicy) => void
}): () => Promise<void> {
  let inFlight: Promise<void> | null = null
  return () => {
    if (
      !options.isPackaged ||
      getActiveBunAotRolloutPolicy(options.userDataPath, options.appVersion) !== null
    ) {
      return Promise.resolve()
    }
    inFlight ??= readCachedBunAotRolloutPolicy(options.userDataPath, options.appVersion)
      .then((cached) => {
        if (cached && options.isAlive()) {
          options.onPolicy(cached)
        }
      })
      .catch(() => {})
      .finally(() => {
        inFlight = null
      })
    return inFlight
  }
}

const POST_STARTUP_HOUSEKEEPING_DELAY_MS = 5_000

/** Runs boot housekeeping immediately when Bun was checked/active, or defers past initial window creation when off. */
export function startBunAotBootHousekeeping(options: {
  immediate: boolean
  explicitOptOut: boolean
  bootActive: boolean
  disabledAfterFailure: boolean
  isAlive: () => boolean
  isEnabled: () => boolean
  isRolloutEnabled: () => boolean
  hydrateCachedPolicy: () => Promise<void>
  syncMarker: (knownBinaryPresent?: boolean) => Promise<void>
  onBootInitialized: (binaryPresent: boolean) => void
}): () => void {
  reportStagedBunAotHelperTrips()
  if (options.immediate) {
    void options.syncMarker(options.bootActive && !options.disabledAfterFailure)
    options.onBootInitialized(options.bootActive)
    return () => {}
  }
  // Explicit opt-outs revoke shared CLI markers immediately; deferred housekeeping runs after startup settles.
  if (options.explicitOptOut) {
    void options.syncMarker(false)
  }
  let cancelled = false
  const timer = setTimeout(() => {
    void options
      .hydrateCachedPolicy()
      .catch(() => {})
      .finally(() => {
        if (cancelled || !options.isAlive()) {
          return
        }
        if (!options.explicitOptOut && !options.isEnabled() && !options.isRolloutEnabled()) {
          void options.syncMarker(false)
        }
        options.onBootInitialized(false)
      })
  }, POST_STARTUP_HOUSEKEEPING_DELAY_MS)
  unrefTimer(timer)
  return () => {
    cancelled = true
    clearTimeout(timer)
  }
}

/** A restart right after opting in must see that choice before it asks for the file. */
let pendingOptIn: Promise<void> = Promise.resolve()

export function bindBunAotSettingsAndManagerSync(options: {
  store: Store
  state: EarlyBunAotSafetyState
  lifecycle: LifecycleController
  manager: BunAotRuntimeManager
  policyChannel: ReleaseAssetPolicyChannel | undefined
  isEnabled: () => boolean
  isExplicitOptOut: () => boolean
  onOptedIn: () => Promise<void>
  hydrateCachedPolicy: () => Promise<void>
  syncMarker: (knownBinaryPresent?: boolean) => Promise<void>
}): () => void {
  const { lifecycle, manager } = options
  const unsubscribeSettings = options.store.onSettingsChanged((updates) => {
    if ('experimentalBunAotRuntime' in updates || 'experimentalBunAotRuntimeOptOut' in updates) {
      if (updates.experimentalBunAotRuntime === true) {
        options.state.disabledAfterFailure = false
        options.state.failureMarkerChecked = true
        lifecycle.resetCircuitBreaker()
        // Queue the durable clear immediately so it orders before any later failure write.
        const clearPromise = manager.clearFailureCircuitBreaker()
        pendingOptIn = Promise.allSettled([clearPromise, options.hydrateCachedPolicy()])
          .then(() => {
            void options.syncMarker()
            manager.notifyRolloutStateChanged()
            return options.onOptedIn()
          })
          .catch(() => {})
        return
      }
      if (!options.isEnabled()) {
        options.state.installCancelEpoch += 1
        lifecycle.cancelPendingWork()
        lifecycle.revokeCliMarkers(options.isExplicitOptOut() ? undefined : options.policyChannel)
      }
      void options.syncMarker()
      manager.notifyRolloutStateChanged()
    }
  })
  let lastManagerState: BunAotRuntimeStatus['state'] | null = null
  const unsubscribeManager = manager.subscribe((status) => {
    const prev = lastManagerState
    lastManagerState = status.state
    if (status.state === 'ready') {
      void options.syncMarker(true)
    } else if (status.state === 'not-installed' && prev !== null && prev !== 'not-installed') {
      void options.syncMarker(false)
    }
  })
  return () => {
    unsubscribeSettings()
    unsubscribeManager()
  }
}

/** Past this a restart goes ahead, and the terminal daemon changes runtime at a later one. */
const DAEMON_JIT_WAIT_MS = 45_000

export function createBunAotIpcActions(options: {
  state: EarlyBunAotSafetyState & {
    lifecycle: LifecycleController | null
    hydrateCachedPolicy: (() => Promise<void>) | null
  }
  manager: BunAotRuntimeManager
  ensureLifecycleStarted: () => Promise<unknown>
  getUserDataPath: () => string
  getAppVersion: () => string
}) {
  const { state, manager } = options
  const hydrateForUi = async (): Promise<void> => {
    await options.ensureLifecycleStarted()
    await state.hydrateCachedPolicy?.()
    await ensureFailureMarkerChecked(
      state,
      options.getUserDataPath(),
      options.getAppVersion(),
      () => state.lifecycle !== null
    )
    if (state.disabledAfterFailure) {
      state.lifecycle?.tripCircuitBreaker()
    }
  }
  return {
    getStatus: () => hydrateForUi().then(() => manager.getStatus()),
    install: async () => {
      const epoch = state.installCancelEpoch
      await hydrateForUi()
      await state.lifecycle?.waitForPendingPrune()
      if (
        !state.lifecycle ||
        epoch !== state.installCancelEpoch ||
        getActiveBunAotRolloutPolicy(options.getUserDataPath(), options.getAppVersion())?.killSwitch
      ) {
        return manager.getStatus()
      }
      const status = await manager.install({ clearCircuitBreaker: true })
      if (status.state === 'ready') {
        const waited = new AbortController()
        await Promise.race([
          pendingOptIn.then(deliverDaemonJitNow),
          delay(DAEMON_JIT_WAIT_MS, undefined, { signal: waited.signal }).catch(() => {})
        ])
        waited.abort()
      }
      return status
    },
    cancel: () => {
      state.installCancelEpoch += 1
      return manager.cancel()
    },
    remove: () => {
      state.installCancelEpoch += 1
      return manager.remove()
    }
  }
}
