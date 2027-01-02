import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { IpcHandleRegistrar } from './lazy-ipc-group'
import type { BunAotRolloutPolicy } from '#shared/runtime/bun-aot-rollout-policy'
import {
  BUN_AOT_RUNTIME_PROGRESS_CHANNEL,
  type BunAotRuntimeStatus
} from '#shared/runtime/bun-aot-runtime-contract'
import { ORCA_DISABLE_BUN_AOT_RUNTIME_ENV } from '#shared/runtime/desktop-bun-aot-runtime'
import type { Store } from '../persistence/loading-store/store'
import { releaseAssetPolicyChannelForAppVersion } from '../remote-policies/release-asset-policy-live-update'
import {
  getActiveBunAotRolloutPolicy,
  onBunAotRolloutPolicyUpdated
} from '../bun-runtime/bun-aot-rollout-policy-live-update'
import {
  createBunAotCliMarkerSync,
  resolveBunAotTarget
} from '../bun-runtime/bun-aot-runtime-download'
import { writeBunAotDisabledAfterFailureMarker } from '../bun-runtime/bun-aot-runtime-boot'
import { selectDaemonJitForOptIn } from '../bun-runtime/bun-aot-staged-rollout'
import { readLinuxPackageType } from '../updater/linux-package/linux-update-package-type'
import { setInstalledLinuxPackageType } from '../bun-runtime/installed-daemon-helper'
import { deliverDaemonJitNow } from '../bun-runtime/daemon-jit-delivery'
import {
  createInitialEarlyBunAotSafetyState,
  disableBunAotForFutureSpawns,
  EMPTY_BUN_AOT_BOOT_OUTCOME,
  evaluateStoreBunAotRollout,
  resolveBunAotCliRevokeScope,
  runBunAotBootPreparation,
  shouldReadBunAotAtBoot,
  syncStoreBunAotRolloutEnrolled,
  type EarlyBunAotSafetyState,
  type PreparedBunAotBootOutcome
} from '../bun-runtime/bun-aot-runtime-early-safety'
import {
  applyBunAotLivePolicyUpdate,
  bindBunAotSettingsAndManagerSync,
  createBunAotIpcActions,
  createBunAotPolicyCacheHydrator,
  startBunAotBootHousekeeping
} from '../bun-runtime/bun-aot-runtime-policy-sync'
import {
  createBunAotRuntimeLifecycleController,
  setBunAotRuntimePrestageHandler
} from '../bun-runtime/bun-aot-runtime-lifecycle'
import {
  BunAotRuntimeManager,
  trackBunAotRuntimeAutoDisabled,
  trackBunAotRuntimeBootOutcome
} from '../bun-runtime/bun-aot-runtime-manager'

type LifecycleController = ReturnType<typeof createBunAotRuntimeLifecycleController>

type BootState = EarlyBunAotSafetyState & {
  manager: BunAotRuntimeManager | null
  lifecycle: LifecycleController | null
  lifecycleStarted: boolean
  handlersRegistered: boolean
  bootTracked: boolean
  checkedAtBoot: boolean
  hydrateCachedPolicy: (() => Promise<void>) | null
  resourcesPath: string | undefined
  preparePromise: Promise<PreparedBunAotBootOutcome>
}

let bootState: BootState | null = null

function getOrCreateBootState(store: Store): BootState {
  if (bootState) {
    return bootState
  }
  const app = getAppEnvironment()
  const userDataPath = app.getPath('userData')
  const appVersion = app.getVersion()
  const resourcesPath = app.isPackaged() ? process.resourcesPath : undefined
  const checkedAtBoot = shouldReadBunAotAtBoot({
    store,
    appVersion,
    isPackaged: app.isPackaged()
  })
  const state: BootState = {
    ...createInitialEarlyBunAotSafetyState(),
    manager: null,
    lifecycle: null,
    lifecycleStarted: false,
    handlersRegistered: false,
    bootTracked: false,
    checkedAtBoot,
    hydrateCachedPolicy: null,
    resourcesPath,
    preparePromise: Promise.resolve(EMPTY_BUN_AOT_BOOT_OUTCOME)
  }
  // Also when Bun is off now: turning it on later picks and clears this install's switch.
  const linuxPackageTypeKnown = readLinuxPackageType().then(setInstalledLinuxPackageType)
  if (!checkedAtBoot) {
    disableBunAotForFutureSpawns()
  } else {
    state.preparePromise = runBunAotBootPreparation({
      state,
      store,
      userDataPath,
      appVersion,
      resourcesPath,
      isPackaged: app.isPackaged(),
      linuxPackageTypeKnown
    })
  }
  bootState = state
  return state
}

function getOrCreateManager(state: BootState, store: Store): BunAotRuntimeManager {
  const app = getAppEnvironment()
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
      state.breaker.reset()
      state.lifecycle?.resetCircuitBreaker()
    },
    onNoExecInstallFailure: () => {
      const userDataPath = app.getPath('userData')
      const appVersion = app.getVersion()
      state.disabledAfterFailure = true
      state.breaker.trip()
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
  const app = getAppEnvironment()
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
    const isEnabled = (): boolean =>
      !state.disabledAfterFailure && state.failureMarkerChecked && isRolloutEnabled()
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
      breaker: state.breaker,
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
    const applyPolicyUpdate = (policy: BunAotRolloutPolicy): void =>
      applyBunAotLivePolicyUpdate({
        policy,
        store,
        state,
        lifecycle,
        manager,
        userDataPath,
        appVersion,
        policyChannel,
        isAlive: () => state.lifecycle === lifecycle,
        isRolloutEnabled,
        isEnabled,
        syncMarker
      })
    const hydrateCachedPolicy = createBunAotPolicyCacheHydrator({
      isPackaged: app.isPackaged(),
      userDataPath,
      appVersion,
      isAlive: () => state.lifecycle === lifecycle,
      onPolicy: applyPolicyUpdate
    })
    state.hydrateCachedPolicy = hydrateCachedPolicy
    const unbindSettingsAndManager = bindBunAotSettingsAndManagerSync({
      store,
      state,
      lifecycle,
      manager,
      policyChannel,
      isEnabled,
      isExplicitOptOut,
      onOptedIn: async () => {
        await selectDaemonJitForOptIn({
          userDataPath,
          appVersion,
          isPackaged: app.isPackaged(),
          isOptedOut: isExplicitOptOut
        })
        await deliverDaemonJitNow()
      },
      hydrateCachedPolicy,
      syncMarker
    })
    const unsubscribePolicy = onBunAotRolloutPolicyUpdated(applyPolicyUpdate)
    setBunAotRuntimePrestageHandler((nextVersion) => lifecycle.prestageForUpdate(nextVersion))
    const cancelHousekeeping = startBunAotBootHousekeeping({
      immediate: boot.active || state.checkedAtBoot,
      explicitOptOut: isExplicitOptOut(),
      bootActive: boot.active,
      disabledAfterFailure: state.disabledAfterFailure,
      isAlive: () => state.lifecycle === lifecycle,
      isEnabled,
      isRolloutEnabled,
      hydrateCachedPolicy,
      syncMarker,
      onBootInitialized: (binaryPresent) => lifecycle.onBootInitialized(binaryPresent)
    })
    app.onWillQuit(() => {
      state.installCancelEpoch += 1
      cancelHousekeeping()
      unbindSettingsAndManager()
      unsubscribePolicy()
      setBunAotRuntimePrestageHandler(null)
      lifecycle.dispose()
      state.lifecycle = null
      state.hydrateCachedPolicy = null
    })
    const latestPolicy = getActiveBunAotRolloutPolicy(userDataPath, appVersion)
    if (latestPolicy) {
      applyPolicyUpdate(latestPolicy)
    }
  }
  return manager
}

export function registerBunAotRuntimeHandlers(
  store: Store,
  ipc: IpcHandleRegistrar,
  broadcast: (channel: typeof BUN_AOT_RUNTIME_PROGRESS_CHANNEL, status: BunAotRuntimeStatus) => void
): void {
  const app = getAppEnvironment()
  const state = getOrCreateBootState(store)
  void startBunAotRuntimeLifecycle(store)
  if (state.handlersRegistered) {
    return
  }
  state.handlersRegistered = true
  const manager = getOrCreateManager(state, store)
  const publish = (status: BunAotRuntimeStatus): void =>
    broadcast(BUN_AOT_RUNTIME_PROGRESS_CHANNEL, status)
  manager.subscribe(publish)
  const actions = createBunAotIpcActions({
    state,
    manager,
    ensureLifecycleStarted: () => startBunAotRuntimeLifecycle(store),
    getUserDataPath: () => app.getPath('userData'),
    getAppVersion: () => app.getVersion()
  })
  ipc.handle('app:bunAotRuntime:getStatus', actions.getStatus)
  ipc.handle('app:bunAotRuntime:install', actions.install)
  ipc.handle('app:bunAotRuntime:cancel', actions.cancel)
  ipc.handle('app:bunAotRuntime:remove', actions.remove)
}
