import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import type { BackendConnectionState } from '#shared/backend/backend-service-contract'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'

import { UpdaterSettings } from '../updater/lifecycle/updater-settings'
import type { UpdaterSetupOptions } from '../updater/lifecycle/updater-setup'

const { setupAutoUpdater, applyProxyToElectronUpdaterSession } = vi.hoisted(() => ({
  setupAutoUpdater: vi.fn((_window: BrowserWindow | null, _options: UpdaterSetupOptions) => {}),
  applyProxyToElectronUpdaterSession: vi.fn(async () => {})
}))

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0-test', once: () => {}, removeListener: () => {} }
}))

vi.mock('../updater/updater-service-slot', () => ({
  loadUpdaterService: async () => ({
    setupAutoUpdater,
    resolveUpdateInstallMode: () => 'auto'
  })
}))

vi.mock('../updater/lifecycle/electron-updater-proxy-session', () => ({
  applyProxyToElectronUpdaterSession
}))

vi.mock('../updater/releases/updater-emergency-policy', () => ({
  getEmergencyUpdateFloor: () => null,
  watchEmergencyUpdateFloor: () => () => {}
}))

import { ensureAutoUpdaterConfigured } from '../updater/lifecycle/main-window-updater'
import { scheduleBackendUpdates } from './backend-updates'
import { resetBackendTeamCapabilities } from './backend-team-capabilities'

function makeFakeBackend() {
  let state: BackendConnectionState = {
    connected: false,
    unavailable: false,
    phase: 'starting',
    incarnation: null
  }
  const listeners = new Set<(next: BackendConnectionState) => void>()
  const stub = {
    getConnectionState: () => state,
    onConnectionStateChanged: (listener: (next: BackendConnectionState) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    callRuntimeControl: vi.fn(async () => ({ workingAgents: false, chatMove: false })),
    readRuntimeControl: vi.fn(async () => ({ workingAgents: false, chatMove: false }))
  }
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the BackendSupervisor methods scheduleBackendUpdates uses.
    backend: stub as unknown as BackendSupervisor,
    listenerCount: () => listeners.size,
    giveUp() {
      state = { connected: false, unavailable: true, phase: 'unavailable', incarnation: null }
      for (const listener of Array.from(listeners)) {
        listener(state)
      }
    }
  }
}

function makeFakeWindow(): BrowserWindow {
  const emitter = new EventEmitter()
  const stub = {
    isDestroyed: () => false,
    once: emitter.once.bind(emitter)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the BrowserWindow methods scheduleMainWindowAutoUpdaterSetup uses.
  return stub as unknown as BrowserWindow
}

function scheduleForTest(backend: BackendSupervisor, snapshotReady: Promise<void>): void {
  const nativeSettings = createDetachedNativeSettingsProjection('/orca-updates-test')
  const nativeUiWritesStub = { prepareRestart: vi.fn(async () => {}) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only prepareRestart for scheduleBackendUpdates.
  const nativeUiWrites = nativeUiWritesStub as unknown as BackendNativeUiWrites
  const backendCheckpointsStub = { awaitPending: vi.fn(async () => null) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only awaitPending for scheduleBackendUpdates.
  const backendCheckpoints = backendCheckpointsStub as unknown as BackendShutdownCheckpointClient
  scheduleBackendUpdates(makeFakeWindow(), {
    backend,
    nativeSettings,
    nativeUiWrites,
    backendCheckpoints,
    snapshotReady
  })
}

it('allows updater setup after late backend give-up with automatic updates off', async () => {
  resetBackendTeamCapabilities()
  const backend = makeFakeBackend()
  scheduleForTest(backend.backend, new Promise<void>(() => {}))
  const ready = ensureAutoUpdaterConfigured()
  backend.giveUp()
  await ready

  expect(setupAutoUpdater).toHaveBeenCalledTimes(1)
  const settings = new UpdaterSettings()
  settings.connect(setupAutoUpdater.mock.calls[0][1])
  expect(settings.areBackgroundChecksEnabled()).toBe(false)
  expect(settings.isAutomaticDownloadAndInstallEnabled()).toBe(false)
  expect(backend.listenerCount()).toBe(0)
})
