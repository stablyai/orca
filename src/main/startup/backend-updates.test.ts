import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { BackendConnectionState } from '#shared/backend/backend-service-contract'
import type { UpdateCheckOptions, UpdateStatus } from '#shared/updater/update-status-types'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import type { LocalBuildCandidate } from '../local-builds/local-build-candidate'
import type { UpdaterSetupOptions } from '../updater/lifecycle/updater-setup'
import type * as ResolveDefaultReleaseFeed from '../updater/releases/resolve-default-release-feed'

const mocks = vi.hoisted(() => ({
  readOfflineUpdaterSettingsFromProfileState: vi.fn(),
  applyElectronProxySettings: vi.fn(async () => ({ source: 'none' })),
  applyProxyToElectronUpdaterSession: vi.fn(async () => {}),
  showOpenDialog: vi.fn(),
  showMessageBox: vi.fn(),
  loadLocalBuildCandidate: vi.fn(),
  assertLocalBuildCompatibility: vi.fn(async () => ({ liveTerminalCount: 0 })),
  getServeUpdateHandoffFailure: vi.fn<() => { reason: string; targetVersion?: string } | null>(
    () => null
  ),
  teamReady: Promise.resolve('known' as const),
  autoUpdaterCheckForUpdates: vi.fn<() => Promise<unknown>>(async () => undefined)
}))

const electron = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.324',
      getPath: () => '/tmp'
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    fakeElectronUpdater: Object.assign(new EventEmitter(), {
      autoDownload: false,
      allowDowngrade: false,
      disableDifferentialDownload: false,
      autoInstallOnAppQuit: false,
      autoRunAppAfterInstall: true,
      allowPrerelease: false,
      logger: null as unknown,
      setFeedURL: vi.fn(),
      checkForUpdates: () => mocks.autoUpdaterCheckForUpdates()
    })
  }
})

vi.mock('electron', () => ({
  app: electron.app,
  autoUpdater: electron.autoUpdater,
  powerMonitor: electron.powerMonitor,
  BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
  dialog: {
    showOpenDialog: mocks.showOpenDialog,
    showMessageBox: mocks.showMessageBox
  }
}))
vi.mock('../persistence/profile-state/offline-access/profile-state-offline-settings', () => ({
  readOfflineUpdaterSettingsFromProfileState: mocks.readOfflineUpdaterSettingsFromProfileState
}))
vi.mock('../network/proxy-settings', () => ({
  applyElectronProxySettings: mocks.applyElectronProxySettings
}))
vi.mock('../updater/lifecycle/electron-updater-proxy-session', () => ({
  applyProxyToElectronUpdaterSession: mocks.applyProxyToElectronUpdaterSession,
  prepareElectronUpdaterProxySession: vi.fn(),
  handleElectronUpdaterProxyLogin: vi.fn()
}))
vi.mock('../updater/electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => electron.fakeElectronUpdater
}))
vi.mock('../updater/releases/resolve-default-release-feed', async (importOriginal) => {
  const actual = await importOriginal<typeof ResolveDefaultReleaseFeed>()
  return {
    ...actual,
    resolveDefaultReleaseFeed: async () => ({
      kind: 'ready',
      url: 'http://127.0.0.1:1/releases/v1.4.999',
      includePrerelease: false,
      source: 'primary',
      prereleaseFallback: null,
      lastGoodTag: null,
      tags: ['v1.4.999']
    })
  }
})
vi.mock('../updater/releases/updater-emergency-policy', () => ({
  getEmergencyUpdateFloor: () => undefined,
  watchEmergencyUpdateFloor: () => () => {}
}))
vi.mock('../updater/mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: vi.fn()
}))
vi.mock('../updater/serve-update-handoff', () => ({
  getServeUpdateHandoffFailure: mocks.getServeUpdateHandoffFailure,
  hasServeUpdateSupervisor: () => false
}))
vi.mock('../local-builds/local-build-candidate', () => ({
  loadLocalBuildCandidate: mocks.loadLocalBuildCandidate
}))
vi.mock('../local-builds/local-build-compatibility', () => ({
  assertLocalBuildCompatibility: mocks.assertLocalBuildCompatibility
}))
vi.mock('./backend-team-capabilities', () => ({
  whenBackendTeamCapabilitiesReady: () => mocks.teamReady
}))

import { ensureAutoUpdaterConfigured } from '../updater/lifecycle/main-window-updater'
import * as updaterService from '../updater/updater-service'
import { getLoadedUpdateStatus } from '../updater/updater-service-slot'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import { scheduleBackendUpdates } from './backend-updates'

let nextWebContentsId = 1

function createFakeWindow() {
  const sent: { channel: string; payload: unknown }[] = []
  let destroyed = false
  const webContents = Object.assign(new EventEmitter(), {
    id: nextWebContentsId++,
    isDestroyed: () => destroyed,
    isCrashed: () => false,
    send: (channel: string, payload: unknown) => {
      if (destroyed) {
        throw new Error('Object has been destroyed')
      }
      sent.push({ channel, payload })
    }
  })
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => destroyed,
    isFocused: () => false,
    webContents
  })
  const destroy = (): void => {
    destroyed = true
    win.emit('closed')
    webContents.emit('destroyed')
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BrowserWindow cannot be instantiated without Electron; updater setup and registry only read these members.
  return { win: win as unknown as BrowserWindow, sent, destroy }
}

function updateStatuses(sent: { channel: string; payload: unknown }[]): UpdateStatus[] {
  return sent
    .filter((entry) => entry.channel === 'updater:status')
    .map((entry) => entry.payload as UpdateStatus)
}

const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

type FakeBackendSupervisor = Pick<
  BackendSupervisor,
  | 'getConnectionState'
  | 'onConnectionStateChanged'
  | 'hasEverBeenReady'
  | 'callRuntimeControl'
  | 'readRuntimeControl'
>

function createFakeBackend() {
  let state: BackendConnectionState = {
    connected: false,
    unavailable: false,
    phase: 'starting',
    incarnation: null
  }
  const listeners = new Set<(next: BackendConnectionState) => void>()
  const fake = {
    getConnectionState: () => ({ ...state }),
    onConnectionStateChanged: (fn: (next: BackendConnectionState) => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    hasEverBeenReady: () => false,
    callRuntimeControl: vi.fn<BackendSupervisor['callRuntimeControl']>(),
    readRuntimeControl: vi.fn<BackendSupervisor['readRuntimeControl']>()
  } satisfies FakeBackendSupervisor
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BackendSupervisor has private fields; scheduleBackendUpdates only calls the Pick-checked methods above.
    backend: fake as unknown as BackendSupervisor,
    setState(next: BackendConnectionState) {
      state = next
      for (const fn of listeners) {
        fn({ ...state })
      }
    },
    markUnavailable() {
      this.setState({
        connected: false,
        unavailable: true,
        phase: 'unavailable',
        incarnation: null
      })
    }
  }
}

function createNoopDeps() {
  const noopCheckpoints: BackendShutdownCheckpointClient = {
    stage: vi.fn<BackendShutdownCheckpointClient['stage']>(() => ({
      staged: { ok: true },
      durable: Promise.resolve({ ok: true })
    })),
    awaitPending: vi.fn(async () => ({ ok: true })),
    onWindowClosed: vi.fn(),
    trackedWindowCount: () => 0
  }
  const noopWrites: BackendNativeUiWrites = {
    seedMainWindowPlace: vi.fn(async () => {}),
    applyIncomingUi: vi.fn(),
    onConnectionChanged: vi.fn(),
    flushOrThrow: vi.fn(async () => {}),
    flushForQuit: vi.fn(async () => {}),
    prepareRestart: vi.fn(async () => {}),
    preparePlainRestart: vi.fn(async () => {}),
    dispose: vi.fn()
  }
  return { noopCheckpoints, noopWrites }
}

async function bootFreshBackendUpdates(options?: {
  openSecondWindow?: boolean
  handoffFailure?: { reason: string; targetVersion?: string } | null
}) {
  electron.app.emit('will-quit')
  electron.app.removeAllListeners()
  electron.autoUpdater.removeAllListeners()
  electron.powerMonitor.removeAllListeners()
  electron.fakeElectronUpdater.removeAllListeners()
  mocks.showOpenDialog.mockReset()
  mocks.showMessageBox.mockReset()
  mocks.loadLocalBuildCandidate.mockReset()
  mocks.autoUpdaterCheckForUpdates.mockReset()
  mocks.autoUpdaterCheckForUpdates.mockResolvedValue(undefined)
  mocks.getServeUpdateHandoffFailure.mockReturnValue(options?.handoffFailure ?? null)
  mocks.readOfflineUpdaterSettingsFromProfileState.mockRejectedValue(
    new Error('SQLITE_BUSY: database is locked')
  )
  vi.resetModules()

  const [
    { registerAppWindow: registerWin, resetAppWindowRegistryForTests: resetRegistry },
    { ensureAutoUpdaterConfigured: ensureConfigured },
    freshUpdaterService,
    { getLoadedUpdateStatus: getLoadedStatus, loadUpdaterService },
    { scheduleBackendUpdates: scheduleUpdates }
  ] = await Promise.all([
    import('../window/app-window-registry'),
    import('../updater/lifecycle/main-window-updater'),
    import('../updater/updater-service'),
    import('../updater/updater-service-slot'),
    import('./backend-updates')
  ])

  resetRegistry()
  const mainWin = createFakeWindow()
  registerWin(mainWin.win, { kind: 'main', restore: 'none' })
  const secondWin = options?.openSecondWindow ? createFakeWindow() : null
  if (secondWin) {
    registerWin(secondWin.win, { kind: 'workspace', restore: 'none', windowKey: 'ws-2' })
  }
  const { noopCheckpoints, noopWrites } = createNoopDeps()
  const fakeBackend = createFakeBackend()
  const nativeSettings = createDetachedNativeSettingsProjection('/tmp')
  const snapshot = Promise.withResolvers<void>()
  let live = false
  scheduleUpdates(mainWin.win, {
    backend: fakeBackend.backend,
    nativeSettings,
    nativeUiWrites: noopWrites,
    backendCheckpoints: noopCheckpoints,
    profileLocation: {
      dataFile: '/tmp/c.json',
      databaseFile: '/tmp/c.sqlite',
      profileId: 'p-updater'
    },
    hasLiveSnapshot: () => live,
    snapshotReady: snapshot.promise
  })

  const clickCheck = (checkOptions?: UpdateCheckOptions): Promise<void> =>
    ensureConfigured()
      .then(() => loadUpdaterService())
      .then((service) => {
        service.checkForUpdatesFromMenu(checkOptions)
      })

  return {
    mainWin,
    secondWin,
    fakeBackend,
    nativeSettings,
    resolveLive: () => {
      live = true
      snapshot.resolve()
    },
    ensureConfigured,
    clickCheck,
    freshUpdaterService,
    getLoadedStatus
  }
}

afterEach(() => {
  electron.app.emit('will-quit')
  electron.app.removeAllListeners()
  electron.autoUpdater.removeAllListeners()
  electron.powerMonitor.removeAllListeners()
  electron.fakeElectronUpdater.removeAllListeners()
  resetAppWindowRegistryForTests()
  mocks.getServeUpdateHandoffFailure.mockReturnValue(null)
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('scheduleBackendUpdates failed early read', () => {
  it('shows checking and waits for live settings or unavailable before completing setup', async () => {
    const setupSpy = vi
      .spyOn(updaterService, 'setupAutoUpdater')
      .mockImplementation((_window: BrowserWindow | null, _opts?: UpdaterSetupOptions) => {})
    mocks.readOfflineUpdaterSettingsFromProfileState.mockRejectedValue(
      new Error('Unsupported profile state database schema: 2')
    )
    const { noopCheckpoints, noopWrites } = createNoopDeps()

    // Case 1: failed read waits for late live settings and uses them instead of defaults.
    const liveCase = createFakeWindow()
    registerAppWindow(liveCase.win, { kind: 'main', restore: 'none' })
    const liveBackend = createFakeBackend()
    const liveNative = createDetachedNativeSettingsProjection('/tmp')
    let isLive = false
    const snapshot1 = Promise.withResolvers<void>()
    scheduleBackendUpdates(liveCase.win, {
      backend: liveBackend.backend,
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
      expect(updateStatuses(liveCase.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    )
    expect(liveSetupDone).toBe(false)
    expect(setupSpy).not.toHaveBeenCalled()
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

    const liveOpts = setupSpy.mock.calls[0]?.[1]
    expect(liveOpts?.getReleaseChannelOverride?.()).toBe('rc')
    expect(liveOpts?.getUpdateDelayDays?.()).toBe(3)
    expect(mocks.applyElectronProxySettings).toHaveBeenCalledWith(
      expect.objectContaining({ httpProxyUrl: 'http://127.0.0.1:8888' })
    )

    // Case 2: failed read with dead backend waits for unavailable, then falls back to plain manual defaults.
    electron.app.emit('will-quit')
    resetAppWindowRegistryForTests()
    setupSpy.mockClear()
    const deadCase = createFakeWindow()
    registerAppWindow(deadCase.win, { kind: 'main', restore: 'none' })
    const deadBackend = createFakeBackend()
    const deadNative = createDetachedNativeSettingsProjection('/tmp')
    const snapshot2 = Promise.withResolvers<void>()
    scheduleBackendUpdates(deadCase.win, {
      backend: deadBackend.backend,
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
      expect(updateStatuses(deadCase.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    )
    expect(deadSetupDone).toBe(false)
    expect(setupSpy).not.toHaveBeenCalled()

    deadBackend.markUnavailable()
    await deadPending

    const deadOpts = setupSpy.mock.calls[0]?.[1]
    expect(deadOpts?.getReleaseChannelOverride?.()).toBeNull()
    expect(deadOpts?.getUpdateDelayDays?.()).toBe(0)
    expect(deadOpts?.areAutomaticUpdatesKnown?.()).toBe(false)
  })

  it('clears pre-setup checking on local-build file-picker cancel while keeping secondary windows quiet during wait', async () => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    try {
      const ctx = await bootFreshBackendUpdates({ openSecondWindow: true })
      mocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })

      const clickPromise = ctx.clickCheck({ localBuild: true })
      await vi.waitFor(() =>
        expect(updateStatuses(ctx.mainWin.sent)).toEqual([
          { state: 'checking', userInitiated: true }
        ])
      )
      expect(updateStatuses(ctx.secondWin!.sent)).toEqual([])
      expect(ctx.getLoadedStatus()).toEqual({ state: 'checking', userInitiated: true })

      ctx.fakeBackend.markUnavailable()
      await clickPromise
      await vi.waitFor(() => expect(mocks.showOpenDialog).toHaveBeenCalledTimes(1))
      await nextTurn()

      expect(updateStatuses(ctx.mainWin.sent)).toEqual([
        { state: 'checking', userInitiated: true },
        { state: 'idle' }
      ])
      expect(updateStatuses(ctx.secondWin!.sent)).toEqual([{ state: 'idle' }])
      expect(ctx.getLoadedStatus()).toEqual({ state: 'idle' })
    } finally {
      platformSpy.mockRestore()
    }
  })

  it('clears pre-setup checking on local-build confirmation cancel', async () => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    try {
      const ctx = await bootFreshBackendUpdates()
      const closeCandidate = vi.fn(async () => {})
      const candidate: LocalBuildCandidate = {
        version: '1.4.999',
        compatibility: {
          formatVersion: 1,
          appId: 'com.stablyai.orca',
          buildId: 'local-1',
          version: '1.4.999',
          commit: '0000000',
          stateSchemaVersion: 1,
          readableStateSchemaVersions: [1],
          daemonProtocolVersion: 1,
          attachableDaemonProtocolVersions: [1],
          platform: 'darwin',
          architecture: 'arm64'
        },
        manifestContent: 'version: 1.4.999\n',
        artifacts: new Map(),
        close: closeCandidate
      }
      mocks.showOpenDialog.mockResolvedValue({
        canceled: false,
        filePaths: ['/tmp/latest-mac.yml']
      })
      mocks.loadLocalBuildCandidate.mockResolvedValue(candidate)
      mocks.showMessageBox.mockResolvedValue({ response: 1 })

      const clickPromise = ctx.clickCheck({ localBuild: true })
      await vi.waitFor(() =>
        expect(updateStatuses(ctx.mainWin.sent)).toEqual([
          { state: 'checking', userInitiated: true }
        ])
      )

      ctx.fakeBackend.markUnavailable()
      await clickPromise
      await vi.waitFor(() => expect(closeCandidate).toHaveBeenCalledTimes(1))
      await nextTurn()

      expect(updateStatuses(ctx.mainWin.sent)).toEqual([
        { state: 'checking', userInitiated: true },
        { state: 'idle' }
      ])
      expect(ctx.getLoadedStatus()).toEqual({ state: 'idle' })
    } finally {
      platformSpy.mockRestore()
    }
  })

  it('keeps an ordinary early check in checking without sending idle between pre-setup and real checking', async () => {
    const ctx = await bootFreshBackendUpdates({ openSecondWindow: true })
    const checkDeferred = Promise.withResolvers<void>()
    mocks.autoUpdaterCheckForUpdates.mockReturnValue(checkDeferred.promise)

    const clickPromise = ctx.clickCheck()
    await vi.waitFor(() =>
      expect(updateStatuses(ctx.mainWin.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    )
    expect(updateStatuses(ctx.secondWin!.sent)).toEqual([])

    ctx.resolveLive()
    await clickPromise
    await nextTurn()
    await vi.waitFor(() => expect(mocks.autoUpdaterCheckForUpdates).toHaveBeenCalledTimes(1))

    expect(updateStatuses(ctx.mainWin.sent)).toEqual([
      { state: 'checking', userInitiated: true },
      { state: 'checking', userInitiated: true }
    ])
    expect(updateStatuses(ctx.secondWin!.sent)).toEqual([{ state: 'idle' }])

    electron.fakeElectronUpdater.emit('checking-for-update')
    electron.fakeElectronUpdater.emit('update-not-available')
    checkDeferred.resolve()
    await vi.waitFor(() =>
      expect(updateStatuses(ctx.mainWin.sent)).toEqual([
        { state: 'checking', userInitiated: true },
        { state: 'checking', userInitiated: true },
        { state: 'not-available', userInitiated: true }
      ])
    )
    expect(ctx.getLoadedStatus()).toEqual({ state: 'not-available', userInitiated: true })
  })

  it('keeps a pinned early check in checking without sending idle between pre-setup and real checking', async () => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    try {
      const ctx = await bootFreshBackendUpdates({ openSecondWindow: true })
      const checkDeferred = Promise.withResolvers<void>()
      mocks.autoUpdaterCheckForUpdates.mockReturnValue(checkDeferred.promise)

      const clickPromise = ctx.clickCheck({ channel: 'stable', targetTag: 'v1.4.999' })
      await vi.waitFor(() =>
        expect(updateStatuses(ctx.mainWin.sent)).toEqual([
          { state: 'checking', userInitiated: true }
        ])
      )
      expect(updateStatuses(ctx.secondWin!.sent)).toEqual([])

      ctx.fakeBackend.markUnavailable()
      await clickPromise
      await nextTurn()
      await vi.waitFor(() => expect(mocks.autoUpdaterCheckForUpdates).toHaveBeenCalledTimes(1))

      expect(updateStatuses(ctx.mainWin.sent)).toEqual([
        { state: 'checking', userInitiated: true },
        { state: 'checking', userInitiated: true }
      ])
      expect(updateStatuses(ctx.secondWin!.sent)).toEqual([{ state: 'idle' }])

      electron.fakeElectronUpdater.emit('checking-for-update')
      electron.fakeElectronUpdater.emit('update-not-available')
      checkDeferred.resolve()
      await vi.waitFor(() =>
        expect(updateStatuses(ctx.mainWin.sent)).toEqual([
          { state: 'checking', userInitiated: true },
          { state: 'checking', userInitiated: true },
          { state: 'not-available', userInitiated: true }
        ])
      )
    } finally {
      platformSpy.mockRestore()
    }
  })

  it('preserves a real status emitted during setup and syncs secondary windows without overwriting with idle', async () => {
    const ctx = await bootFreshBackendUpdates({
      openSecondWindow: true,
      handoffFailure: { reason: 'install-failed', targetVersion: '1.4.999' }
    })

    const setupPromise = ctx.ensureConfigured()
    await vi.waitFor(() =>
      expect(updateStatuses(ctx.mainWin.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    )
    expect(updateStatuses(ctx.secondWin!.sent)).toEqual([])

    ctx.fakeBackend.markUnavailable()
    await setupPromise
    await nextTurn()

    expect(updateStatuses(ctx.mainWin.sent)).toEqual([
      { state: 'checking', userInitiated: true },
      expect.objectContaining({
        state: 'error',
        failurePhase: 'install',
        version: '1.4.999'
      })
    ])
    expect(updateStatuses(ctx.secondWin!.sent)).toEqual([
      expect.objectContaining({
        state: 'error',
        failurePhase: 'install',
        version: '1.4.999'
      })
    ])
    expect(ctx.getLoadedStatus()).toMatchObject({
      state: 'error',
      failurePhase: 'install',
      version: '1.4.999'
    })
  })

  it('cancels deferred main-window idle when the app quits in the same turn', async () => {
    const ctx = await bootFreshBackendUpdates({ openSecondWindow: true })
    const setupPromise = ctx.ensureConfigured()
    await vi.waitFor(() =>
      expect(updateStatuses(ctx.mainWin.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    )

    ctx.fakeBackend.markUnavailable()
    await setupPromise
    electron.app.emit('will-quit')
    await nextTurn()

    expect(updateStatuses(ctx.mainWin.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    expect(updateStatuses(ctx.secondWin!.sent)).toEqual([{ state: 'idle' }])
    expect(ctx.getLoadedStatus()).toEqual({ state: 'idle' })
  })

  it('skips deferred main-window idle when the main window closes in the same turn', async () => {
    const ctx = await bootFreshBackendUpdates({ openSecondWindow: true })
    const setupPromise = ctx.ensureConfigured()
    await vi.waitFor(() =>
      expect(updateStatuses(ctx.mainWin.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    )

    ctx.fakeBackend.markUnavailable()
    await setupPromise
    ctx.mainWin.destroy()
    await nextTurn()

    expect(updateStatuses(ctx.mainWin.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    expect(updateStatuses(ctx.secondWin!.sent)).toEqual([{ state: 'idle' }])
  })

  it('clears pre-setup checking on setup failure without interfering with a retry in the same turn', async () => {
    const ctx = await bootFreshBackendUpdates({ openSecondWindow: true })
    const setupSpy = vi
      .spyOn(ctx.freshUpdaterService, 'setupAutoUpdater')
      .mockImplementationOnce(() => {
        throw new Error('setup boom')
      })

    const firstSetup = ctx.ensureConfigured()
    await vi.waitFor(() =>
      expect(updateStatuses(ctx.mainWin.sent)).toEqual([{ state: 'checking', userInitiated: true }])
    )

    ctx.fakeBackend.markUnavailable()
    await expect(firstSetup).rejects.toThrow('setup boom')
    expect(updateStatuses(ctx.mainWin.sent)).toEqual([
      { state: 'checking', userInitiated: true },
      { state: 'idle' }
    ])
    expect(updateStatuses(ctx.secondWin!.sent)).toEqual([{ state: 'idle' }])

    // Retry immediately in the same turn; setup now succeeds and no stale idle interrupts it.
    setupSpy.mockRestore()
    const checkDeferred = Promise.withResolvers<void>()
    mocks.autoUpdaterCheckForUpdates.mockReturnValue(checkDeferred.promise)
    await ctx.clickCheck()
    await nextTurn()
    await vi.waitFor(() => expect(mocks.autoUpdaterCheckForUpdates).toHaveBeenCalledTimes(1))

    expect(updateStatuses(ctx.mainWin.sent)).toEqual([
      { state: 'checking', userInitiated: true },
      { state: 'idle' },
      { state: 'checking', userInitiated: true },
      { state: 'checking', userInitiated: true }
    ])
    electron.fakeElectronUpdater.emit('update-not-available')
    checkDeferred.resolve()
  })
})
