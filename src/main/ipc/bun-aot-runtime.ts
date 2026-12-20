import { app, ipcMain } from 'electron'
import type { BunAotRolloutPolicy } from '../../shared/runtime/bun-aot-rollout-policy'
import {
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '../../shared/runtime/bun-aot-runtime-contract'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '../../shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { releaseAssetPolicyChannelForAppVersion } from '../remote-policies/release-asset-policy-live-update'
import {
  getActiveBunAotRolloutPolicy,
  onBunAotRolloutPolicyUpdated
} from '../runtime/bun-aot-rollout-policy-live-update'
import { createBunAotCliMarkerSync, resolveBunAotTarget } from '../runtime/bun-aot-runtime-download'
import { writeBunAotDisabledAfterFailureMarker } from '../runtime/bun-aot-runtime-boot'
import {
  applyBunAotLivePolicyUpdate,
  disableBunAotForFutureSpawns,
  evaluateStoreBunAotRollout,
  resolveBunAotCliRevokeScope,
  runBunAotBootPreparation,
  shouldReadBunAotAtBoot,
  startBunAotBootHousekeeping,
  syncStoreBunAotRolloutEnrolled,
  type EarlyBunAotSafetyState,
  type PreparedBunAotBootOutcome
} from '../runtime/bun-aot-runtime-early-safety'
import {
  createBunAotRuntimeLifecycleController,
  setBunAotRuntimePrestageHandler
} from '../runtime/bun-aot-runtime-lifecycle'
import {
  BunAotRuntimeManager,
  trackBunAotRuntimeAutoDisabled,
  trackBunAotRuntimeBootOutcome
} from '../runtime/bun-aot-runtime-manager'
import { sendToAllFullWindows } from '../window/app-window-routing'
import { isFullTrustUIRenderer } from './ui'

type LifecycleController = ReturnType<typeof createBunAotRuntimeLifecycleController>

type BootState = EarlyBunAotSafetyState & {
  manager: BunAotRuntimeManager | null
  lifecycle: LifecycleController | null
  lifecycleStarted: boolean
  handlersRegistered: boolean
  bootTracked: boolean
  checkedAtBoot: boolean
  resourcesPath: string | undefined
  preparePromise: Promise<PreparedBunAotBootOutcome>
}

let bootState: BootState | null = null

function getOrCreateBootState(store: Store): BootState {
  if (bootState) {
    return bootState
  }
  const userDataPath = app.getPath('userData')
  const appVersion = app.getVersion()
  const resourcesPath = app.isPackaged ? process.resourcesPath : undefined
  const checkedAtBoot = shouldReadBunAotAtBoot({
    store,
    appVersion,
    isPackaged: app.isPackaged
  })
  const state: BootState = {
    manager: null,
    lifecycle: null,
    lifecycleStarted: false,
    handlersRegistered: false,
    bootTracked: false,
    checkedAtBoot,
    failureMarkerChecked: false,
    disabledAfterFailure: false,
    earlyFallbackCount: 0,
    pendingAutoDisabledReason: null,
    unsubscribeEarlyPolicy: null,
    resourcesPath,
    preparePromise: Promise.resolve({
      boot: { active: false, bundled: false, disabledAfterFailure: false },
      decision: { enabled: false, enrollment: 'off', enrolledByRollout: false, killSwitched: false }
    })
  }
  if (!checkedAtBoot) {
    disableBunAotForFutureSpawns()
    bootState = state
    return state
  }
  state.preparePromise = runBunAotBootPreparation({
    state,
    store,
    userDataPath,
    appVersion,
    resourcesPath,
    isPackaged: app.isPackaged
  })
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
      state.failureMarkerChecked = true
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
  return (await getOrCreateBootState(store).preparePromise).boot.active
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
    if (state.checkedAtBoot) {
      syncStoreBunAotRolloutEnrolled(store, appVersion, decision.enrolledByRollout)
    }
    const syncMarker = createBunAotCliMarkerSync({
      userDataPath,
      appVersion,
      resourcesPath: state.resourcesPath,
      isEnabled,
      getRevokeScope
    })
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
        state.failureMarkerChecked = true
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
          state.failureMarkerChecked = true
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
    const applyPolicyUpdate = (policy: BunAotRolloutPolicy): void =>
      applyBunAotLivePolicyUpdate({
        policy,
        store,
        state,
        userDataPath,
        appVersion,
        policyChannel,
        isAlive: () => state.lifecycle === lifecycle,
        isEnabled,
        syncMarker,
        handleKillSwitch: () => lifecycle.handleKillSwitch(),
        tripCircuitBreaker: () => lifecycle.tripCircuitBreaker(),
        scheduleSelfHealIfNeeded: () => lifecycle.scheduleSelfHealIfNeeded(),
        cancelAutoWork: () => lifecycle.cancelPendingWork({ autoOnly: true }),
        revokeCliMarkers: (channel) => lifecycle.revokeCliMarkers(channel),
        notifyRolloutStateChanged: () => manager.notifyRolloutStateChanged()
      })
    const unsubscribePolicy = onBunAotRolloutPolicyUpdated(applyPolicyUpdate)
    setBunAotRuntimePrestageHandler((nextVersion) => lifecycle.prestageForUpdate(nextVersion))
    const cancelHousekeeping = startBunAotBootHousekeeping({
      immediate: boot.active || state.checkedAtBoot,
      bootActive: boot.active,
      disabledAfterFailure: state.disabledAfterFailure,
      isEnabled,
      syncMarker,
      onBootInitialized: (binaryPresent) => lifecycle.onBootInitialized(binaryPresent)
    })
    app.once('will-quit', () => {
      cancelHousekeeping()
      unsubscribeSettings()
      unsubscribeManager()
      unsubscribePolicy()
      setBunAotRuntimePrestageHandler(null)
      lifecycle.dispose()
      state.lifecycle = null
    })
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
