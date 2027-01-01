import { app, type BrowserWindow } from 'electron'
import type { NetworkProxySettings } from '#shared/network/network-proxy'
import { isReleaseChannel } from '#shared/updater/release-channel'
import { normalizeUpdateDelayDays } from '#shared/updater/update-delay'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { backendRoleMessages } from '../backend-desktop/backend-supervisor-state'
import type { DetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { createBackendDesktopCoreCalls } from '../ipc/runtime-client/backend-core-calls'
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
import { applyProxyToElectronUpdaterSession } from '../updater/lifecycle/electron-updater-proxy-session'
import {
  ensureAutoUpdaterConfigured,
  scheduleMainWindowAutoUpdaterSetup
} from '../updater/lifecycle/main-window-updater'
import {
  applyAutomaticUpdatesSetting,
  setPreSetupCheckingStatus
} from '../updater/updater-service-slot'
import { mainWindow } from '../window/app-window-registry'
import {
  areBackendTeamCapabilitiesKnown,
  whenBackendTeamCapabilitiesReady
} from './backend-team-capabilities'

const EMPTY_PROXY_SETTINGS: NetworkProxySettings = { httpProxyUrl: '', httpProxyBypassRules: '' }

type BackendUpdatesSupervisor = Pick<
  BackendSupervisor,
  | 'getConnectionState'
  | 'onConnectionStateChanged'
  | 'hasEverBeenReady'
  | 'callRuntimeControl'
  | 'readRuntimeControl'
>

function applyBothProxySessions(settings: NetworkProxySettings): Promise<unknown> {
  return Promise.allSettled([
    applyElectronProxySettings(settings),
    applyProxyToElectronUpdaterSession(settings)
  ])
}

/** Keep the updater in main and ask the owner of the profile to prepare each restart. */
export function scheduleBackendUpdates(
  window: BrowserWindow,
  options: {
    backend: BackendUpdatesSupervisor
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
  let offlineReadPromise: Promise<void> | null = null
  let earlySetupStarted = false
  let liveAutomationActivated = false
  let disposed = false

  const isLive = (): boolean => hasLiveSnapshot()
  const isNeverReadyWithoutSettings = (): boolean =>
    !backend.hasEverBeenReady() && !isLive() && backend.getConnectionState().incarnation === null
  const areAutomaticUpdatesKnown = (): boolean =>
    isLive() && areBackendTeamCapabilitiesKnown() && !isActiveTeamSessionUnreadable()

  const waitForSnapshotOrUnavailable = (): Promise<void> => {
    if (isLive() || disposed || backend.getConnectionState().unavailable) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) {
          return
        }
        settled = true
        unsubscribe()
        app.off('will-quit', finish)
        resolve()
      }
      const unsubscribe = backend.onConnectionStateChanged((next) => {
        if (next.unavailable) {
          finish()
        }
      })
      app.once('will-quit', finish)
      void snapshotReady.then(finish)
      if (isLive() || disposed || backend.getConnectionState().unavailable) {
        finish()
      }
    })
  }

  const prepareForSetup = async (): Promise<void> => {
    await whenBackendTeamCapabilitiesReady()
    if (isLive() || disposed) {
      return
    }
    earlySetupStarted = true
    offlineReadPromise ??= (async () => {
      let loaded: OfflineUpdaterSettings | null = null
      try {
        const { readOfflineUpdaterSettingsFromProfileState } =
          await import('../persistence/profile-state/offline-access/profile-state-offline-settings')
        loaded = await readOfflineUpdaterSettingsFromProfileState(profileLocation)
      } catch (error) {
        console.warn('[updater] Failed to read offline update settings:', error)
      }
      if (isLive() || disposed) {
        return
      }
      if (loaded) {
        offlineSettings = loaded
        // Enqueue synchronously while pre-live so a later live snapshot apply orders after this.
        await applyBothProxySessions(loaded)
        return
      }
      setPreSetupCheckingStatus(true)
      const target = mainWindow() ?? window
      if (target && !target.isDestroyed() && !target.webContents.isDestroyed()) {
        try {
          target.webContents.send('updater:status', { state: 'checking', userInitiated: true })
        } catch {}
      }
      try {
        await waitForSnapshotOrUnavailable()
      } finally {
        setPreSetupCheckingStatus(false)
      }
      if (disposed) {
        throw new Error('Orca is shutting down.')
      }
      if (isLive()) {
        await applyBothProxySessions(nativeSettings.getSettings())
      }
    })()
    await offlineReadPromise
  }

  const activateLiveAutomationIfReady = (): void => {
    if (disposed || liveAutomationActivated || !areAutomaticUpdatesKnown()) {
      return
    }
    liveAutomationActivated = true
    unsubscribeTeamCapabilities()
    applyAutomaticUpdatesSetting({ forceImmediate: true })
  }
  const unsubscribeTeamCapabilities = onTeamCapabilitiesInvalidated(() => {
    if (isLive() && !disposed) {
      activateLiveAutomationIfReady()
    }
  })
  app.once('will-quit', () => {
    disposed = true
    unsubscribeTeamCapabilities()
  })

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
    await whenBackendTeamCapabilitiesReady()
    if (!disposed) {
      activateLiveAutomationIfReady()
    }
  })

  scheduleMainWindowAutoUpdaterSetup(window, nativeSettings, {
    whenReady: Promise.all([snapshotReady, whenBackendTeamCapabilitiesReady()]).then(() => {}),
    prepareForSetup,
    getProxySettings: () =>
      isLive() ? nativeSettings.getSettings() : (offlineSettings ?? EMPTY_PROXY_SETTINGS),
    getReleaseChannelOverride: () => {
      if (!isLive()) {
        return offlineSettings?.releaseChannelOverride ?? null
      }
      const override = nativeSettings.getUI().releaseChannelOverride
      return isReleaseChannel(override) ? override : null
    },
    getUpdateDelayDays: () =>
      normalizeUpdateDelayDays(
        isLive()
          ? nativeSettings.getSettings().updateDelayDays
          : (offlineSettings?.updateDelayDays ?? 0)
      ),
    areAutomaticUpdatesKnown,
    hasWorkingAgents: () =>
      isNeverReadyWithoutSettings()
        ? Promise.resolve(true)
        : core.getUpdateBlockers().then(
            (facts) => facts.workingAgents,
            () => true
          ),
    // A lost backend moves nothing; the install itself then reports the lost connection.
    isBackendMovingChat: () =>
      isNeverReadyWithoutSettings()
        ? Promise.resolve(false)
        : core.getUpdateBlockers().then(
            (facts) => facts.chatMove,
            () => false
          ),
    onBeforeUpdateQuitFailure: 'abort',
    createBackendCheck: () => {
      const { incarnation } = backend.getConnectionState()
      if (incarnation === null && !backend.hasEverBeenReady() && !isLive()) {
        const assertStillAbsent = (): void => {
          if (!isNeverReadyWithoutSettings()) {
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
      const assertConnected = (): void => {
        const current = backend.getConnectionState()
        if (!incarnation || !current.connected || current.incarnation !== incarnation) {
          throw new Error(backendRoleMessages('runtime').disconnected)
        }
      }
      return { read: core.getUpdateBlockers, assertConnected }
    },
    onBeforeUpdateQuit: async () => {
      // The result includes past failures, even for closed windows. This restart requires its own save.
      const checkpoint = await backendCheckpoints.awaitPending()
      if (isNeverReadyWithoutSettings()) {
        if (!checkpoint.ok) {
          throw new Error(backendRoleMessages('runtime').disconnected)
        }
        return
      }
      await nativeUiWrites.prepareRestart()
    }
  })
}
