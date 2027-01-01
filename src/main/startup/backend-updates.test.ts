import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { BackendConnectionState } from '#shared/backend/backend-service-contract'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import type { UpdaterSetupOptions } from '../updater/lifecycle/updater-setup'

const mocks = vi.hoisted(() => ({
  readOfflineUpdaterSettingsFromProfileState: vi.fn(),
  applyElectronProxySettings: vi.fn(async () => ({ source: 'none' })),
  applyProxyToElectronUpdaterSession: vi.fn(async () => {}),
  setupAutoUpdater: vi.fn(),
  applyAutomaticUpdatesSetting: vi.fn(),
  sendToMainWindow: vi.fn(),
  teamReady: Promise.resolve('known' as const)
}))

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.324',
      getPath: () => '/tmp'
    })
  }
})

vi.mock('electron', () => ({ app: electron.app }))
vi.mock('../persistence/profile-state/offline-access/profile-state-offline-settings', () => ({
  readOfflineUpdaterSettingsFromProfileState: mocks.readOfflineUpdaterSettingsFromProfileState
}))
vi.mock('../network/proxy-settings', () => ({
  applyElectronProxySettings: mocks.applyElectronProxySettings
}))
vi.mock('../updater/lifecycle/electron-updater-proxy-session', () => ({
  applyProxyToElectronUpdaterSession: mocks.applyProxyToElectronUpdaterSession
}))
vi.mock('../updater/updater-service', () => ({
  setupAutoUpdater: mocks.setupAutoUpdater,
  resolveUpdateInstallMode: () => 'interactive',
  applyAutomaticUpdatesSetting: mocks.applyAutomaticUpdatesSetting
}))
vi.mock('../updater/releases/updater-emergency-policy', () => ({
  getEmergencyUpdateFloor: () => undefined,
  watchEmergencyUpdateFloor: () => () => {}
}))
vi.mock('../updater/releases/updater-release-policy', () => ({
  applyEmergencyUpdateFloor: (policy: unknown) => policy
}))
vi.mock('./backend-team-capabilities', () => ({
  whenBackendTeamCapabilitiesReady: () => mocks.teamReady
}))
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveTeamCapabilities: () => undefined,
  getActiveTeamProfileScope: () => undefined,
  isActiveTeamSessionUnreadable: () => false,
  onTeamCapabilitiesInvalidated: () => () => {}
}))
vi.mock('../window/app-window-registry', () => ({
  mainWindow: () => null
}))
vi.mock('../window/app-window-routing', () => ({
  sendToMainWindow: mocks.sendToMainWindow
}))

import { ensureAutoUpdaterConfigured } from '../updater/lifecycle/main-window-updater'
import { getLoadedUpdateStatus } from '../updater/updater-service-slot'
import { scheduleBackendUpdates } from './backend-updates'

function createFakeWindow() {
  const sent: { channel: string; payload: unknown }[] = []
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload })
      }
    }
  })
  return { win: win as unknown as BrowserWindow, sent }
}

function createFakeBackend() {
  let state: BackendConnectionState = {
    connected: false,
    unavailable: false,
    phase: 'starting',
    incarnation: null
  }
  const listeners = new Set<(next: BackendConnectionState) => void>()
  return {
    backend: {
      getConnectionState: () => ({ ...state }),
      onConnectionStateChanged: (fn: (next: BackendConnectionState) => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
      hasEverBeenReady: () => false,
      callRuntimeControl: vi.fn(),
      readRuntimeControl: vi.fn()
    },
    setState(next: BackendConnectionState) {
      state = next
      for (const fn of listeners) {
        fn({ ...state })
      }
    }
  }
}

afterEach(() => {
  electron.app.emit('will-quit')
  electron.app.removeAllListeners()
  vi.clearAllMocks()
})

describe('scheduleBackendUpdates failed early read', () => {
  it('shows checking and waits for live settings or unavailable before completing setup', async () => {
    mocks.readOfflineUpdaterSettingsFromProfileState.mockRejectedValue(
      new Error('Unsupported profile state database schema: 2')
    )
    const noopCheckpoints = {
      stage: vi.fn(),
      awaitPending: vi.fn(async () => ({ ok: true })),
      onWindowClosed: vi.fn(),
      trackedWindowCount: () => 0
    } as unknown as BackendShutdownCheckpointClient
    const noopWrites = {
      prepareRestart: vi.fn(async () => {})
    } as unknown as BackendNativeUiWrites

    // Case 1: failed read waits for late live settings and uses them instead of defaults.
    const liveCase = createFakeWindow()
    const liveBackend = createFakeBackend()
    const liveNative = createDetachedNativeSettingsProjection('/tmp')
    let isLive = false
    const snapshot1 = Promise.withResolvers<void>()
    scheduleBackendUpdates(liveCase.win, {
      backend: liveBackend.backend as unknown as BackendSupervisor,
      nativeSettings: liveNative,
      nativeUiWrites: noopWrites,
      backendCheckpoints: noopCheckpoints,
      profileLocation: { dataFile: '/tmp/a.json', databaseFile: '/tmp/a.sqlite', profileId: 'p1' },
      hasLiveSnapshot: () => isLive,
      snapshotReady: snapshot1.promise
    })

    let liveSetupDone = false
    const livePending = ensureAutoUpdaterConfigured().then(() => {
      liveSetupDone = true
    })
    await vi.waitFor(() =>
      expect(mocks.sendToMainWindow).toHaveBeenCalledWith('updater:status', {
        state: 'checking',
        userInitiated: true
      })
    )
    expect(liveSetupDone).toBe(false)
    expect(mocks.setupAutoUpdater).not.toHaveBeenCalled()
    expect(getLoadedUpdateStatus()).toEqual({ state: 'checking', userInitiated: true })

    liveNative.applySettings({
      ...liveNative.getSettings(),
      updateDelayDays: 3,
      httpProxyUrl: 'http://127.0.0.1:8888',
      httpProxyBypassRules: 'localhost'
    })
    liveNative.applyUi({ ...liveNative.getUI(), releaseChannelOverride: 'rc' })
    isLive = true
    snapshot1.resolve()
    await livePending

    const liveOpts = mocks.setupAutoUpdater.mock.calls[0]?.[1] as UpdaterSetupOptions
    expect(liveOpts.getReleaseChannelOverride?.()).toBe('rc')
    expect(liveOpts.getUpdateDelayDays?.()).toBe(3)
    expect(mocks.applyElectronProxySettings).toHaveBeenCalledWith(
      expect.objectContaining({ httpProxyUrl: 'http://127.0.0.1:8888' })
    )

    // Case 2: failed read with dead backend waits for unavailable, then falls back to plain manual defaults.
    electron.app.emit('will-quit')
    vi.clearAllMocks()
    const deadCase = createFakeWindow()
    const deadBackend = createFakeBackend()
    const deadNative = createDetachedNativeSettingsProjection('/tmp')
    const snapshot2 = Promise.withResolvers<void>()
    scheduleBackendUpdates(deadCase.win, {
      backend: deadBackend.backend as unknown as BackendSupervisor,
      nativeSettings: deadNative,
      nativeUiWrites: noopWrites,
      backendCheckpoints: noopCheckpoints,
      profileLocation: { dataFile: '/tmp/b.json', databaseFile: '/tmp/b.sqlite', profileId: 'p2' },
      hasLiveSnapshot: () => false,
      snapshotReady: snapshot2.promise
    })

    let deadSetupDone = false
    const deadPending = ensureAutoUpdaterConfigured().then(() => {
      deadSetupDone = true
    })
    await vi.waitFor(() =>
      expect(mocks.sendToMainWindow).toHaveBeenCalledWith('updater:status', {
        state: 'checking',
        userInitiated: true
      })
    )
    expect(deadSetupDone).toBe(false)
    expect(mocks.setupAutoUpdater).not.toHaveBeenCalled()

    deadBackend.setState({
      connected: false,
      unavailable: true,
      phase: 'unavailable',
      incarnation: null
    })
    await deadPending

    const deadOpts = mocks.setupAutoUpdater.mock.calls[0]?.[1] as UpdaterSetupOptions
    expect(deadOpts.getReleaseChannelOverride?.()).toBeNull()
    expect(deadOpts.getUpdateDelayDays?.()).toBe(0)
    expect(deadOpts.areAutomaticUpdatesKnown?.()).toBe(false)
  })
})
