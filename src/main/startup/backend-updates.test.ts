import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BackendConnectionState } from '#shared/backend/backend-service-contract'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'

const {
  appListeners,
  onceWrappers,
  emitApp,
  setupAutoUpdater,
  applyProxyToElectronUpdaterSession
} = vi.hoisted(() => {
  const listeners = new Map<string, Set<() => void>>()
  return {
    appListeners: listeners,
    onceWrappers: new WeakMap<() => void, () => void>(),
    emitApp: (event: string) => {
      for (const fn of Array.from(listeners.get(event) ?? [])) {
        fn()
      }
    },
    setupAutoUpdater: vi.fn(),
    applyProxyToElectronUpdaterSession: vi.fn(async () => {})
  }
})

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0-test',
    on: (event: string, fn: () => void) => {
      const set = appListeners.get(event) ?? new Set()
      set.add(fn)
      appListeners.set(event, set)
    },
    once: (event: string, fn: () => void) => {
      const wrapped = () => {
        appListeners.get(event)?.delete(wrapped)
        fn()
      }
      const set = appListeners.get(event) ?? new Set()
      set.add(wrapped)
      appListeners.set(event, set)
      onceWrappers.set(fn, wrapped)
    },
    removeListener: (event: string, fn: () => void) => {
      const set = appListeners.get(event)
      set?.delete(fn)
      const wrapped = onceWrappers.get(fn)
      if (wrapped) {
        set?.delete(wrapped)
      }
    }
  }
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

vi.mock('../updater/releases/updater-release-policy', () => ({
  applyEmergencyUpdateFloor: () => undefined
}))

import { ensureAutoUpdaterConfigured } from '../updater/lifecycle/main-window-updater'
import { scheduleBackendUpdates } from './backend-updates'
import { resetBackendTeamCapabilities } from './backend-team-capabilities'

function makeFakeBackend(initial: { state: BackendConnectionState; gaveUp: boolean }) {
  let state = initial.state
  let gaveUp = initial.gaveUp
  const listeners = new Set<(next: BackendConnectionState) => void>()
  const stub = {
    hasGivenUp: () => gaveUp,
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
      gaveUp = true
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

async function settledWithin(promise: Promise<void>, ms = 50): Promise<boolean> {
  return Promise.race([
    promise.then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))
  ])
}

describe('scheduleBackendUpdates startup wait settlement', () => {
  beforeEach(() => {
    appListeners.clear()
    setupAutoUpdater.mockReset()
    applyProxyToElectronUpdaterSession.mockReset()
    resetBackendTeamCapabilities()
  })

  afterEach(() => {
    emitApp('will-quit')
    appListeners.clear()
  })

  it('settles updater setup when the backend gives up before its first settings snapshot, already gave up, or Orca quits', async () => {
    // 1. Backend gives up while Check for Updates is waiting for the first settings snapshot.
    const lateGiveUp = makeFakeBackend({
      state: { connected: false, unavailable: false, phase: 'starting', incarnation: null },
      gaveUp: false
    })
    scheduleForTest(lateGiveUp.backend, new Promise<void>(() => {}))
    const wait1 = ensureAutoUpdaterConfigured()
    expect(await settledWithin(wait1, 20)).toBe(false)
    lateGiveUp.giveUp()
    expect(await settledWithin(wait1, 200)).toBe(true)
    expect(setupAutoUpdater).toHaveBeenCalledTimes(1)
    expect(lateGiveUp.listenerCount()).toBe(0)

    // 2. Backend already gave up before scheduleBackendUpdates subscribed (missed event).
    const alreadyGivenUp = makeFakeBackend({
      state: { connected: false, unavailable: true, phase: 'unavailable', incarnation: null },
      gaveUp: true
    })
    scheduleForTest(alreadyGivenUp.backend, new Promise<void>(() => {}))
    expect(await settledWithin(ensureAutoUpdaterConfigured(), 200)).toBe(true)
    expect(setupAutoUpdater).toHaveBeenCalledTimes(2)
    expect(alreadyGivenUp.listenerCount()).toBe(0)

    // 3. Orca quits while waiting for the first settings snapshot.
    const quitting = makeFakeBackend({
      state: { connected: false, unavailable: false, phase: 'starting', incarnation: null },
      gaveUp: false
    })
    scheduleForTest(quitting.backend, new Promise<void>(() => {}))
    const wait3 = ensureAutoUpdaterConfigured()
    expect(await settledWithin(wait3, 20)).toBe(false)
    emitApp('will-quit')
    expect(await settledWithin(wait3, 200)).toBe(true)
    expect(quitting.listenerCount()).toBe(0)

    // 4. Normal snapshot arrival settles and cleans up backend + quit listeners.
    const normal = makeFakeBackend({
      state: { connected: false, unavailable: false, phase: 'starting', incarnation: null },
      gaveUp: false
    })
    const snapshot = Promise.withResolvers<void>()
    scheduleForTest(normal.backend, snapshot.promise)
    const wait4 = ensureAutoUpdaterConfigured()
    expect(await settledWithin(wait4, 20)).toBe(false)
    snapshot.resolve()
    expect(await settledWithin(wait4, 200)).toBe(true)
    expect(normal.listenerCount()).toBe(0)
  })
})
