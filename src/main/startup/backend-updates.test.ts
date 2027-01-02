import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import type { BackendConnectionState } from '#shared/backend/backend-service-contract'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import type { BackendSupervisor } from '../backend-desktop/backend-supervisor'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import type { BackendNativeUiWrites } from '../ipc/runtime-client/backend-native-ui-writes'
import type { BackendShutdownCheckpointClient } from '../ipc/runtime-client/backend-shutdown-checkpoint'
import type { LocalBuildCandidate } from '../local-builds/local-build-candidate'
import type { UpdaterSetupOptions } from '../updater/lifecycle/updater-setup'
import type * as ResolveDefaultReleaseFeed from '../updater/releases/resolve-default-release-feed'
import type * as UpdaterReleasePolicy from '../updater/releases/updater-release-policy'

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
vi.mock('../updater/nudges/nudge-campaign', () => ({
  fetchNudge: async () => null,
  shouldApplyNudge: () => false
}))
vi.mock('../updater/releases/updater-changelog', () => ({
  fetchChangelog: async () => null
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
vi.mock('../updater/releases/updater-release-policy', async (importOriginal) => {
  const actual = await importOriginal<typeof UpdaterReleasePolicy>()
  return {
    ...actual,
    applyEmergencyUpdateFloor: (policy: unknown) => policy
  }
})
vi.mock('../updater/linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'none',
  isExternallyManagedLinuxInstall: async () => false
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
vi.mock('../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveTeamCapabilities: () => undefined,
  getActiveTeamProfileScope: () => undefined,
  isActiveTeamSessionUnreadable: () => false,
  onTeamCapabilitiesInvalidated: () => () => {}
}))

import { ensureAutoUpdaterConfigured } from '../updater/lifecycle/main-window-updater'
import * as updaterService from '../updater/updater-service'
import { getLoadedUpdateStatus } from '../updater/updater-service-slot'
import { registerAppWindow, resetAppWindowRegistryForTests } from '../window/app-window-registry'
import { scheduleBackendUpdates } from './backend-updates'

let nextWebContentsId = 1

function createFakeWindow() {
  const sent: { channel: string; payload: unknown }[] = []
  const webContents = Object.assign(new EventEmitter(), {
    id: nextWebContentsId++,
    isDestroyed: () => false,
    isCrashed: () => false,
    send: (channel: string, payload: unknown) => {
      sent.push({ channel, payload })
    }
  })
  const win = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    isFocused: () => false,
    webContents
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: BrowserWindow cannot be instantiated without Electron; updater setup and registry only read these members.
  return { win: win as unknown as BrowserWindow, sent }
}

function lastUpdateStatus(sent: { channel: string; payload: unknown }[]): UpdateStatus | undefined {
  for (let i = sent.length - 1; i >= 0; i -= 1) {
    if (sent[i]?.channel === 'updater:status') {
      return sent[i]?.payload as UpdateStatus
    }
  }
  return undefined
}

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
      expect(lastUpdateStatus(liveCase.sent)).toEqual({
        state: 'checking',
        userInitiated: true
      })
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
      expect(lastUpdateStatus(deadCase.sent)).toEqual({
        state: 'checking',
        userInitiated: true
      })
    )
    expect(deadSetupDone).toBe(false)
    expect(setupSpy).not.toHaveBeenCalled()

    deadBackend.setState({
      connected: false,
      unavailable: true,
      phase: 'unavailable',
      incarnation: null
    })
    await deadPending

    const deadOpts = setupSpy.mock.calls[0]?.[1]
    expect(deadOpts?.getReleaseChannelOverride?.()).toBeNull()
    expect(deadOpts?.getUpdateDelayDays?.()).toBe(0)
    expect(deadOpts?.areAutomaticUpdatesKnown?.()).toBe(false)
  })

  it('clears pre-setup checking across real updater setup on local-build cancel without overwriting a newer real status', async () => {
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin')
    try {
      const bootFresh = async (options?: {
        openSecondWindow?: boolean
        handoffFailure?: { reason: string; targetVersion?: string } | null
      }) => {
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
          { getLoadedUpdateStatus: getLoadedStatus },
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
            profileId: 'p-cancel'
          },
          hasLiveSnapshot: () => live,
          snapshotReady: snapshot.promise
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
          freshUpdaterService,
          getLoadedStatus
        }
      }

      // 1. Cancel in the file choice dialog (with a second full window open): both windows return to idle.
      {
        const ctx = await bootFresh({ openSecondWindow: true })
        mocks.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] })
        const setupPromise = ctx.ensureConfigured()
        await vi.waitFor(() =>
          expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({
            state: 'checking',
            userInitiated: true
          })
        )
        // A second window loading during pre-setup wait reads checking via updater:getStatus.
        expect(ctx.getLoadedStatus()).toEqual({ state: 'checking', userInitiated: true })

        ctx.fakeBackend.setState({
          connected: false,
          unavailable: true,
          phase: 'unavailable',
          incarnation: null
        })
        await setupPromise
        ctx.freshUpdaterService.checkForUpdatesFromMenu({ localBuild: true })
        await vi.waitFor(() => expect(mocks.showOpenDialog).toHaveBeenCalledTimes(1))

        expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({ state: 'idle' })
        expect(lastUpdateStatus(ctx.secondWin!.sent)).toEqual({ state: 'idle' })
        expect(ctx.getLoadedStatus()).toEqual({ state: 'idle' })
      }

      // 2. Cancel in the confirmation dialog: candidate closes and window is idle (not checking).
      {
        const ctx = await bootFresh()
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

        const setupPromise = ctx.ensureConfigured()
        await vi.waitFor(() =>
          expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({
            state: 'checking',
            userInitiated: true
          })
        )
        ctx.fakeBackend.setState({
          connected: false,
          unavailable: true,
          phase: 'unavailable',
          incarnation: null
        })
        await setupPromise
        ctx.freshUpdaterService.checkForUpdatesFromMenu({ localBuild: true })
        await vi.waitFor(() => expect(closeCandidate).toHaveBeenCalledTimes(1))

        expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({ state: 'idle' })
        expect(ctx.getLoadedStatus()).toEqual({ state: 'idle' })
      }

      // 3a. Real background check starts on live snapshot during setup and emits update-available BEFORE Cancel:
      {
        const ctx = await bootFresh()
        const openDialogDeferred = Promise.withResolvers<{
          canceled: boolean
          filePaths: string[]
        }>()
        mocks.showOpenDialog.mockReturnValue(openDialogDeferred.promise)
        const checkLaunchDeferred = Promise.withResolvers<void>()
        mocks.autoUpdaterCheckForUpdates.mockReturnValue(checkLaunchDeferred.promise)

        const setupPromise = ctx.ensureConfigured()
        await vi.waitFor(() =>
          expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({
            state: 'checking',
            userInitiated: true
          })
        )
        ctx.nativeSettings.applySettings({
          ...ctx.nativeSettings.getSettings(),
          automaticUpdateMode: 'notify'
        })
        ctx.nativeSettings.applyUi({
          ...ctx.nativeSettings.getUI(),
          lastUpdateCheckAt: 0
        })
        ctx.resolveLive()
        await setupPromise
        ctx.freshUpdaterService.checkForUpdatesFromMenu({ localBuild: true })
        await vi.waitFor(() => expect(mocks.showOpenDialog).toHaveBeenCalledTimes(1))

        // Background check launched by monitors.start() now emits real update-available while dialog is open.
        await vi.waitFor(() => expect(mocks.autoUpdaterCheckForUpdates).toHaveBeenCalledTimes(1))
        electron.fakeElectronUpdater.emit('checking-for-update')
        electron.fakeElectronUpdater.emit('update-available', { version: '1.4.999' })
        checkLaunchDeferred.resolve()
        await vi.waitFor(() =>
          expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({
            state: 'available',
            version: '1.4.999',
            changelog: null
          })
        )

        // Now user cancels the dialog; the newer real status must remain intact.
        openDialogDeferred.resolve({ canceled: true, filePaths: [] })
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({
          state: 'available',
          version: '1.4.999',
          changelog: null
        })
        expect(ctx.getLoadedStatus()).toEqual({
          state: 'available',
          version: '1.4.999',
          changelog: null
        })
      }

      // 3b. Real status arrives synchronously DURING setup (before finishPreSetupChecking):
      //     finishPreSetupChecking must not overwrite it with idle, and must sync other full windows to it.
      {
        const ctx = await bootFresh({
          openSecondWindow: true,
          handoffFailure: { reason: 'install-failed', targetVersion: '1.4.999' }
        })
        const setupPromise = ctx.ensureConfigured()
        await vi.waitFor(() =>
          expect(lastUpdateStatus(ctx.mainWin.sent)).toEqual({
            state: 'checking',
            userInitiated: true
          })
        )
        ctx.fakeBackend.setState({
          connected: false,
          unavailable: true,
          phase: 'unavailable',
          incarnation: null
        })
        await setupPromise

        expect(lastUpdateStatus(ctx.mainWin.sent)).toMatchObject({
          state: 'error',
          failurePhase: 'install',
          version: '1.4.999'
        })
        expect(lastUpdateStatus(ctx.secondWin!.sent)).toMatchObject({
          state: 'error',
          failurePhase: 'install',
          version: '1.4.999'
        })
        expect(ctx.getLoadedStatus()).toMatchObject({
          state: 'error',
          failurePhase: 'install',
          version: '1.4.999'
        })
      }
    } finally {
      platformSpy.mockRestore()
    }
  })
})
