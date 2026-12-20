import { app, ipcMain } from 'electron'
import type {
  BunAotRolloutDecision,
  BunAotRolloutPolicy
} from '../../shared/runtime/bun-aot-rollout-policy'
import {
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { releaseAssetPolicyChannelForAppVersion } from '../remote-policies/release-asset-policy-live-update'
import {
  getActiveBunAotRolloutPolicy,
  onBunAotRolloutPolicyUpdated,
  readCachedBunAotRolloutPolicy
} from '../runtime/bun-aot-rollout-policy-live-update'
import {
  createBunAotCliMarkerSync,
  resolveBunAotTarget,
  revokeAllBunAotCliMarkers
} from '../runtime/bun-aot-runtime-download'
import { writeBunAotDisabledAfterFailureMarker } from '../runtime/bun-aot-runtime-boot'
import {
  disableBunAotForFutureSpawns,
  evaluateStoreBunAotRollout,
  installEarlyBunAotSafetyHooks,
  resolveBunAotCliRevokeScope,
  type EarlyBunAotSafetyState
} from '../runtime/bun-aot-runtime-early-safety'
import {
  createBunAotRuntimeLifecycleController,
  setBunAotRuntimePrestageHandler
} from '../runtime/bun-aot-runtime-lifecycle'
import {
  BunAotRuntimeManager,
  initializeInstalledBunAotRuntime,
  trackBunAotRuntimeAutoDisabled,
  trackBunAotRuntimeBootOutcome,
  type BunAotBootInitResult
} from '../runtime/bun-aot-runtime-manager'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { isFullTrustUIRenderer } from './ui'

type PreparedBootOutcome = { boot: BunAotBootInitResult; decision: BunAotRolloutDecision }
type LifecycleController = ReturnType<typeof createBunAotRuntimeLifecycleController>

type BootState = EarlyBunAotSafetyState & {
  manager: BunAotRuntimeManager | null
  lifecycle: LifecycleController | null
  lifecycleStarted: boolean
  handlersRegistered: boolean
  bootTracked: boolean
  resourcesPath: string | undefined
  decisionPromise: Promise<BunAotRolloutDecision>
  preparePromise: Promise<PreparedBootOutcome>
}

let bootState: BootState | null = null

function getOrCreateBootState(store: Store): BootState {
  if (bootState) {
    return bootState
  }
  const userDataPath = app.getPath('userData')
  const appVersion = app.getVersion()
  const resourcesPath = app.isPackaged ? process.resourcesPath : undefined
  const policyPromise = readCachedBunAotRolloutPolicy(userDataPath, appVersion).catch(() => null)
  // Opt-out is final for this boot. The lifecycle still needs the cache for CLI revocation.
  const decisionPromise =
    store.getSettings().experimentalBunAotRuntimeOptOut === true
      ? Promise.resolve(evaluateStoreBunAotRollout(store, null))
      : policyPromise.then((policy) => evaluateStoreBunAotRollout(store, policy))
  const state: BootState = {
    decisionPromise,
    manager: null,
    lifecycle: null,
    lifecycleStarted: false,
    handlersRegistered: false,
    bootTracked: false,
    disabledAfterFailure: false,
    earlyFallbackCount: 0,
    pendingAutoDisabledReason: null,
    unsubscribeEarlyPolicy: null,
    resourcesPath,
    preparePromise: Promise.all([decisionPromise, policyPromise]).then(
      async ([decision, policy]) => {
        if (policy?.killSwitch === true) {
          const policyChannel = releaseAssetPolicyChannelForAppVersion(appVersion) ?? undefined
          void revokeAllBunAotCliMarkers(userDataPath, policyChannel)
        }
        const boot = await initializeInstalledBunAotRuntime({
          enabled: decision.enabled,
          userDataPath,
          appVersion,
          resourcesPath,
          enrollment: decision.enrollment === 'off' ? undefined : decision.enrollment,
          trackBoot: false
        }).catch(() => ({ active: false, bundled: false, disabledAfterFailure: false }))
        state.disabledAfterFailure = boot.disabledAfterFailure
        if (boot.active) {
          const latest = installEarlyBunAotSafetyHooks(store, state, userDataPath, appVersion)
          return { boot: { ...boot, active: latest.enabled }, decision: latest }
        }
        return { boot, decision }
      }
    )
  }
  bootState = state
  return state
}

function getOrCreateManager(state: BootState, store: Store): BunAotRuntimeManager {
  state.manager ??= new BunAotRuntimeManager(app.getPath('userData'), app.getVersion(), {
    resourcesPath: state.resourcesPath,
    getRolloutState: () => {
      const decision = evaluateStoreBunAotRollout(
        store,
        getActiveBunAotRolloutPolicy(app.getPath('userData'), app.getVersion())
      )
      return {
        enrolledByRollout: decision.enrolledByRollout,
        killSwitched: decision.killSwitched,
        disabledAfterFailure: state.disabledAfterFailure
      }
    },
    onCircuitBreakerCleared: () => {
      state.disabledAfterFailure = false
      state.earlyFallbackCount = 0
      state.lifecycle?.resetCircuitBreaker()
    },
    onNoExecInstallFailure: () => {
      const userDataPath = app.getPath('userData')
      const appVersion = app.getVersion()
      state.disabledAfterFailure = true
      void writeBunAotDisabledAfterFailureMarker(userDataPath, appVersion, 'noexec_filesystem')
    }
  })
  return state.manager
}

/** Resolves the installed Bun AOT binary before any helper process spawns on desktop or serve. */
export async function prepareBunAotRuntimeForBoot(store: Store): Promise<boolean> {
  const state = getOrCreateBootState(store)
  if (!(await state.decisionPromise).enabled) {
    // Core can spawn on Electron while the lifecycle reads the recovery marker.
    disableBunAotForFutureSpawns()
    return false
  }
  return (await state.preparePromise).boot.active
}

/** Starts pruning, update pre-staging, boot self-heal, and boot telemetry once telemetry is ready. */
export async function startBunAotRuntimeLifecycle(store: Store): Promise<BunAotRuntimeManager> {
  const state = getOrCreateBootState(store)
  const { boot, decision } = await state.preparePromise
  const manager = getOrCreateManager(state, store)
  const bootEnrollment = decision.enrollment === 'off' ? undefined : decision.enrollment
  if (!state.bootTracked) {
    state.bootTracked = true
    const enabled =
      decision.enabled &&
      process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] !== '1' &&
      resolveBunAotTarget() !== null
    if (enabled) {
      trackBunAotRuntimeBootOutcome(boot.active, {
        enrollment: bootEnrollment,
        ...(boot.disabledAfterFailure ? { errorCode: 'disabled_after_failure' } : {})
      })
    }
  }
  if (!state.lifecycleStarted) {
    state.lifecycleStarted = true
    state.unsubscribeEarlyPolicy?.()
    state.unsubscribeEarlyPolicy = null
    const userDataPath = app.getPath('userData')
    const appVersion = app.getVersion()
    const isRolloutEnabled = (): boolean =>
      process.env[ORCA_DISABLE_BUN_AOT_RUNTIME_ENV] !== '1' &&
      evaluateStoreBunAotRollout(store, getActiveBunAotRolloutPolicy(userDataPath, appVersion))
        .enabled
    const isEnabled = (): boolean => !state.disabledAfterFailure && isRolloutEnabled()
    const policyChannel = releaseAssetPolicyChannelForAppVersion(appVersion) ?? undefined
    const isExplicitOptOut = (): boolean =>
      store.getSettings().experimentalBunAotRuntimeOptOut === true
    const getRevokeScope = () =>
      resolveBunAotCliRevokeScope({ store, userDataPath, appVersion, policyChannel })
    const syncMarker = createBunAotCliMarkerSync({
      userDataPath,
      appVersion,
      resourcesPath: state.resourcesPath,
      isEnabled,
      getRevokeScope
    })
    void syncMarker(boot.active && !state.disabledAfterFailure)
    const lifecycle = createBunAotRuntimeLifecycleController({
      userDataPath,
      appVersion,
      resourcesPath: state.resourcesPath,
      bundled: boot.bundled,
      disabledAfterFailure: state.disabledAfterFailure,
      initialFallbackCount: state.earlyFallbackCount,
      isEnabled,
      isRolloutEnabled,
      isExplicitOptOut,
      manager,
      onAutoDisabled: (reason) => {
        state.disabledAfterFailure = true
        disableBunAotForFutureSpawns()
        void syncMarker(false)
        manager.notifyRolloutStateChanged()
        trackBunAotRuntimeAutoDisabled(reason, bootEnrollment)
      }
    })
    state.lifecycle = lifecycle
    if (state.pendingAutoDisabledReason) {
      const earlyReason = state.pendingAutoDisabledReason
      state.pendingAutoDisabledReason = null
      trackBunAotRuntimeAutoDisabled(earlyReason, bootEnrollment)
      void syncMarker(false)
      manager.notifyRolloutStateChanged()
    }
    const unsubscribeSettings = store.onSettingsChanged((updates) => {
      if ('experimentalBunAotRuntime' in updates || 'experimentalBunAotRuntimeOptOut' in updates) {
        if (updates.experimentalBunAotRuntime === true) {
          state.disabledAfterFailure = false
          state.earlyFallbackCount = 0
          lifecycle.resetCircuitBreaker()
          void manager.clearFailureCircuitBreaker().finally(() => {
            void syncMarker()
            manager.notifyRolloutStateChanged()
          })
          return
        }
        if (!isEnabled()) {
          lifecycle.cancelPendingWork()
          lifecycle.revokeCliMarkers(isExplicitOptOut() ? undefined : policyChannel)
        }
        void syncMarker()
        manager.notifyRolloutStateChanged()
      }
    })
    let lastManagerState: BunAotRuntimeStatus['state'] | null = null
    const unsubscribeManager = manager.subscribe((status) => {
      const prev = lastManagerState
      lastManagerState = status.state
      if (status.state === 'ready') {
        void syncMarker(true)
      } else if (status.state === 'not-installed' && prev !== null && prev !== 'not-installed') {
        void syncMarker(false)
      }
    })
    const applyPolicyUpdate = (policy: BunAotRolloutPolicy): void => {
      if (policy.killSwitch === true) {
        disableBunAotForFutureSpawns()
        lifecycle.handleKillSwitch()
        void syncMarker(false)
      } else if (isEnabled()) {
        void syncMarker()
        lifecycle.scheduleSelfHealIfNeeded()
      } else {
        lifecycle.cancelPendingWork({ autoOnly: true })
        if (!evaluateStoreBunAotRollout(store, policy).enabled) {
          lifecycle.revokeCliMarkers(policyChannel)
        }
        void syncMarker(false)
      }
      manager.notifyRolloutStateChanged()
    }
    const unsubscribePolicy = onBunAotRolloutPolicyUpdated(applyPolicyUpdate)
    setBunAotRuntimePrestageHandler((nextVersion) => lifecycle.prestageForUpdate(nextVersion))
    app.once('will-quit', () => {
      unsubscribeSettings()
      unsubscribeManager()
      unsubscribePolicy()
      setBunAotRuntimePrestageHandler(null)
      lifecycle.dispose()
      state.lifecycle = null
    })
    lifecycle.onBootInitialized(boot.active)
    const latestPolicy = getActiveBunAotRolloutPolicy(userDataPath, appVersion)
    if (latestPolicy) {
      applyPolicyUpdate(latestPolicy)
    }
  }
  return manager
}

export function registerBunAotRuntimeHandlers(store: Store): void {
  const state = getOrCreateBootState(store)
  void startBunAotRuntimeLifecycle(store)
  if (state.handlersRegistered) {
    return
  }
  state.handlersRegistered = true
  const manager = getOrCreateManager(state, store)

  manager.subscribe((status: BunAotRuntimeStatus) => {
    sendToAllFullWindows(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, status)
  })
  const handleTrusted = <T>(channel: string, fn: () => T): void => {
    ipcMain.handle(channel, (event) => {
      if (!isFullTrustUIRenderer(event.sender)) {
        throw new Error('Unauthorized renderer')
      }
      return fn()
    })
  }
  handleTrusted('app:bunAotRuntime:getStatus', () => manager.getStatus())
  handleTrusted('app:bunAotRuntime:install', () => manager.install({ clearCircuitBreaker: true }))
  handleTrusted('app:bunAotRuntime:cancel', () => manager.cancel())
  handleTrusted('app:bunAotRuntime:remove', () => manager.remove())
}
