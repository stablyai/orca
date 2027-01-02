import { app, type BrowserWindow } from 'electron'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { backendRoleMessages } from '../backend-desktop/backend-supervisor-state'
import type {
  DetachedNativeSettingsProjection,
  NativeSettingsProjection
} from '../core-desktop/native-settings-projection'
import {
  createBackendDesktopCoreCalls,
  type BackendDesktopCoreClient
} from '../ipc/runtime-client/backend-core-calls'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import { applyElectronProxySettings } from '../network/proxy-settings'
import {
  isActiveTeamSessionUnreadable,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import type {
  OfflineUpdaterSettings,
  ProfileStateOfflineLocation
} from '../persistence/profile-state/offline-access/profile-state-offline-settings'
import type { BackendInstallCheck } from '../updater/install/install-preparation'
import { applyProxyToElectronUpdaterSession } from '../updater/lifecycle/electron-updater-proxy-session'
import {
  ensureAutoUpdaterConfigured,
  scheduleMainWindowAutoUpdaterSetup
} from '../updater/lifecycle/main-window-updater'
import {
  applyAutomaticUpdatesSetting,
  getLoadedUpdateStatus,
  setPreSetupCheckingStatus
} from '../updater/updater-service-slot'
import { mainWindow } from '../window/app-window-registry'
import {
  sendToAllFullWindows,
  sendToMainWindow,
  sendToOtherFullWindows
} from '../window/app-window-routing'
import { whenBackendTeamCapabilitiesReady } from './backend-team-capabilities'

/** True while the runtime backend has never reached ready in this run and no live child holds an incarnation. */
export function isBackendNeverReady(
  backend: Pick<BackendSupervisor, 'hasEverBeenReady' | 'getConnectionState'>
): boolean {
  return !backend.hasEverBeenReady() && backend.getConnectionState().incarnation === null
}

function applyBothProxySessions(settings: NetworkProxySettings): Promise<unknown> {
  return Promise.allSettled([
    applyElectronProxySettings(settings),
    applyProxyToElectronUpdaterSession(settings)
  ])
}

function createBackendInstallCheck(
  backend: BackendSupervisor,
  core: Pick<BackendDesktopCoreClient, 'getUpdateBlockers'>
): BackendInstallCheck {
  if (isBackendNeverReady(backend)) {
    const assertStillAbsent = (): void => {
      if (!isBackendNeverReady(backend)) {
        throw new Error(backendRoleMessages('runtime').disconnected)
      }
    }
    return {
      read: async () => {
        assertStillAbsent()
        return { runningWork: true, chatMove: false, wslMove: null }
      },
      assertConnected: assertStillAbsent
    }
  }
  const { incarnation } = backend.getConnectionState()
  const assertConnected = (): void => {
    const current = backend.getConnectionState()
    if (!incarnation || !current.connected || current.incarnation !== incarnation) {
      throw new Error(backendRoleMessages('runtime').disconnected)
    }
  }
  return { read: core.getUpdateBlockers, assertConnected }
}

/** Keep the updater in main and ask the owner of the profile to prepare each restart. */
export function scheduleBackendUpdates(
  window: BrowserWindow,
  options: {
    backend: BackendSupervisor
    nativeSettings: DetachedNativeSettingsProjection
    nativeUiWrites: BackendNativeUiWrites
    backendCheckpoints: BackendShutdownCheckpointClient
    profileLocation: ProfileStateOfflineLocation
    hasLiveSnapshot: () => boolean
    snapshotReady: Promise<void>
  }
): void {
  const {
    backend,
    nativeSettings,
    nativeUiWrites,
    backendCheckpoints,
    profileLocation,
    hasLiveSnapshot,
    snapshotReady
  } = options
  const core = createBackendDesktopCoreCalls(backend)
  let offlineSettings: OfflineUpdaterSettings | null = null
  let earlySetupStarted = false
  let liveAutomationActivated = false
  let teamCapabilitiesLoaded = false
  let disposed = false
  let pendingMainIdleBroadcast: ReturnType<typeof setImmediate> | null = null

  const clearPendingMainIdleBroadcast = (): void => {
    if (pendingMainIdleBroadcast !== null) {
      clearImmediate(pendingMainIdleBroadcast)
      pendingMainIdleBroadcast = null
    }
  }

  const teamCapabilitiesReady = whenBackendTeamCapabilitiesReady().then(() => {
    teamCapabilitiesLoaded = true
  })
  const areAutomaticUpdatesKnown = (): boolean =>
    hasLiveSnapshot() && teamCapabilitiesLoaded && !isActiveTeamSessionUnreadable()

  const activateLiveAutomationIfReady = (): void => {
    if (disposed || liveAutomationActivated || !areAutomaticUpdatesKnown()) {
      return
    }
    liveAutomationActivated = true
    unsubscribeTeamCapabilities()
    applyAutomaticUpdatesSetting({ forceImmediate: true })
  }
  const unsubscribeTeamCapabilities = onTeamCapabilitiesInvalidated(() => {
    if (hasLiveSnapshot() && !disposed) {
      activateLiveAutomationIfReady()
    }
  })
  const quit = new Promise<void>((resolve) => {
    app.once('will-quit', () => {
      disposed = true
      clearPendingMainIdleBroadcast()
      unsubscribeTeamCapabilities()
      resolve()
    })
  })

  const prepareForSetup = async (): Promise<((succeeded: boolean) => void) | void> => {
    await teamCapabilitiesReady
    if (hasLiveSnapshot() || disposed) {
      return
    }
    earlySetupStarted = true
    let loaded: OfflineUpdaterSettings | null = null
    try {
      const { readOfflineUpdaterSettingsFromProfileState } =
        await import('../persistence/profile-state/offline-access/profile-state-offline-settings')
      loaded = await readOfflineUpdaterSettingsFromProfileState(profileLocation)
    } catch (error) {
      console.warn('[updater] Failed to read offline update settings:', error)
    }
    if (hasLiveSnapshot() || disposed) {
      return
    }
    if (loaded) {
      offlineSettings = loaded
      // Enqueue synchronously while pre-live so a later live snapshot apply orders after this.
      await applyBothProxySessions(loaded)
      return
    }
    clearPendingMainIdleBroadcast()
    let preSetupCheckingActive = false
    if (getLoadedUpdateStatus().state === 'idle') {
      preSetupCheckingActive = true
      setPreSetupCheckingStatus(true)
      sendToMainWindow('updater:status', { state: 'checking', userInitiated: true })
    }
    const finishPreSetupChecking = (succeeded: boolean): void => {
      if (!preSetupCheckingActive) {
        return
      }
      preSetupCheckingActive = false
      setPreSetupCheckingStatus(false)
      clearPendingMainIdleBroadcast()
      if (disposed) {
        return
      }
      const currentStatus = getLoadedUpdateStatus()
      if (currentStatus.state !== 'idle') {
        sendToOtherFullWindows(mainWindow()?.webContents.id, 'updater:status', currentStatus)
        return
      }
      if (!succeeded) {
        sendToAllFullWindows('updater:status', currentStatus)
        return
      }
      // Clear secondary windows immediately; wait one turn for a waiting ordinary or pinned check
      // to publish its own status before resetting the main window to idle.
      sendToOtherFullWindows(mainWindow()?.webContents.id, 'updater:status', currentStatus)
      pendingMainIdleBroadcast = setImmediate(() => {
        pendingMainIdleBroadcast = null
        if (disposed) {
          return
        }
        const latestStatus = getLoadedUpdateStatus()
        if (latestStatus.state === 'idle') {
          sendToMainWindow('updater:status', latestStatus)
        }
      })
    }
    try {
      if (!backend.getConnectionState().unavailable) {
        let unsubscribe: (() => void) | undefined
        try {
          await Promise.race([
            snapshotReady,
            quit,
            new Promise<void>((resolve) => {
              unsubscribe = backend.onConnectionStateChanged((next) => {
                if (next.unavailable) {
                  resolve()
                }
              })
            })
          ])
        } finally {
          unsubscribe?.()
        }
      }
      if (disposed) {
        throw new Error('Orca is shutting down.')
      }
      if (hasLiveSnapshot()) {
        await applyBothProxySessions(nativeSettings.getSettings())
      }
    } catch (error) {
      finishPreSetupChecking(false)
      throw error
    }
    return finishPreSetupChecking
  }

  void snapshotReady.then(async () => {
    offlineSettings = null
    if (disposed) {
      return
    }
    if (earlySetupStarted) {
      await ensureAutoUpdaterConfigured().catch(() => {})
      if (disposed) {
        return
      }
      await applyBothProxySessions(nativeSettings.getSettings())
    }
    await teamCapabilitiesReady
    if (!disposed) {
      activateLiveAutomationIfReady()
    }
  })

  const updaterNativeSettings: NativeSettingsProjection = {
    ...nativeSettings,
    getSettings: () =>
      hasLiveSnapshot()
        ? nativeSettings.getSettings()
        : {
            ...nativeSettings.getSettings(),
            httpProxyUrl: offlineSettings?.httpProxyUrl ?? '',
            httpProxyBypassRules: offlineSettings?.httpProxyBypassRules ?? '',
            updateDelayDays: offlineSettings?.updateDelayDays ?? 0
          },
    getUI: () =>
      hasLiveSnapshot()
        ? nativeSettings.getUI()
        : {
            ...nativeSettings.getUI(),
            releaseChannelOverride: offlineSettings?.releaseChannelOverride ?? null
          }
  }

  scheduleMainWindowAutoUpdaterSetup(window, updaterNativeSettings, {
    whenReady: Promise.all([snapshotReady, teamCapabilitiesReady]).then(() => {}),
    prepareForSetup,
    areAutomaticUpdatesKnown,
    hasWorkingAgents: () =>
      isBackendNeverReady(backend)
        ? Promise.resolve(true)
        : core.getUpdateBlockers().then(
            (facts) => facts.workingAgents,
            () => true
          ),
    // A lost backend moves nothing; the install itself then reports the lost connection.
    isBackendMovingChat: () =>
      isBackendNeverReady(backend)
        ? Promise.resolve(false)
        : core.getUpdateBlockers().then(
            (facts) => facts.chatMove,
            () => false
          ),
    onBeforeUpdateQuitFailure: 'abort',
    createBackendCheck: () => createBackendInstallCheck(backend, core),
    onBeforeUpdateQuit: async () => {
      // The result includes past failures, even for closed windows. This restart requires its own save.
      const checkpoint = await backendCheckpoints.awaitPending()
      if (isBackendNeverReady(backend)) {
        if (!checkpoint.ok) {
          throw new Error(backendRoleMessages('runtime').disconnected)
        }
        return
      }
      await nativeUiWrites.prepareRestart()
    }
  })
}
