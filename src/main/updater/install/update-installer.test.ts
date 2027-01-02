import { afterEach, expect, it, vi } from 'vitest'
import type { AutomaticUpdateMode } from '#shared/updater/automatic-update-mode'
import type * as MeteredNetwork from '../lifecycle/metered-network'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import { createUpdaterCollaborators } from '../updater-collaborators'
import {
  AUTO_RESTART_IDLE_RETRY_INITIAL_MS,
  QUIT_AND_INSTALL_DELAY_MS
} from '../lifecycle/updater-state'
import { UpdaterSetup } from '../lifecycle/updater-setup'

const nativeMocks = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const quitAndInstall = vi.fn()
  const downloadUpdate = vi.fn(() => Promise.resolve([]))
  const checkForUpdates = vi.fn(async () => {
    bus.emit('checking-for-update')
    bus.emit('update-available', { version: '2.0.0' })
  })
  const bus = Object.assign(new EventEmitter(), {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    autoRunAppAfterInstall: true,
    allowDowngrade: false,
    disableDifferentialDownload: false,
    logger: null,
    setFeedURL: vi.fn(),
    checkForUpdates,
    downloadUpdate,
    quitAndInstall
  })
  return { bus, quitAndInstall, downloadUpdate, checkForUpdates }
})

vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.0.0',
    commandLine: { getSwitchValue: () => '' },
    getPath: () => '/tmp/orca-test',
    on: vi.fn(),
    prependListener: vi.fn()
  },
  autoUpdater: { on: vi.fn() },
  powerMonitor: { on: vi.fn() }
}))
vi.mock('./mac-install-preflight', () => ({ preflightMacInstall: async () => true }))
vi.mock('../mac-install/updater-mac-install', () => ({
  beginMacUpdateDownload: vi.fn(),
  deferMacQuitUntilInstallerReady: () => false,
  dropWaitingMacQuit: vi.fn(),
  isMacInstallerReady: () => true,
  isMacInstallRequested: () => false,
  isWaitingForMacInstallerReadiness: () => false,
  markMacQuitAndInstallInFlight: vi.fn(),
  prepareRestart: async () => {},
  registerMacUpdaterEvents: vi.fn(),
  resetMacInstallState: vi.fn(),
  setMacInstallPreflightInProgress: vi.fn()
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({ configureMacShipItScheduling: vi.fn() }))
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../linux-package/linux-update-package-type', () => ({
  getLinuxPackageType: () => 'non-root',
  isExternallyManagedLinuxInstall: async () => false
}))
vi.mock('../lifecycle/serve-supervisor-install-park', () => ({
  commitServeSupervisorPark: async () => {},
  refreshDesktopRestartCommit: async () => {},
  releaseServeSupervisorPark: async () => {}
}))
vi.mock('../lifecycle/updater-installer-session-release', () => ({
  freezeWindowListForInstaller: vi.fn(),
  releaseSessionsForInstaller: () => 0,
  resumeWindowListAfterInstallerAbort: vi.fn()
}))
vi.mock('../update-install-exit-watchdog', () => ({
  armUpdateInstallExitWatchdog: vi.fn(),
  disarmUpdateInstallExitWatchdog: vi.fn()
}))
vi.mock('../electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => nativeMocks.bus
}))
vi.mock('../releases/updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: async () => ({ tag: null })
}))
vi.mock('../releases/updater-prerelease-feed', async (importOriginal) => ({
  ...(await importOriginal<typeof PrereleaseFeed>()),
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: ['v2.0.0'] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../lifecycle/metered-network', async (importOriginal) => ({
  ...(await importOriginal<typeof MeteredNetwork>()),
  isMeteredNetwork: async () => false
}))
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../../bun-runtime/bun-aot-runtime-lifecycle', () => ({
  prestageBunAotRuntimeForUpdate: async () => {}
}))

const originalPlatform = process.platform
const originalExecPath = process.execPath

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  Object.defineProperty(process, 'execPath', { value: originalExecPath, configurable: true })
  nativeMocks.bus.removeAllListeners()
  nativeMocks.quitAndInstall.mockReset()
  nativeMocks.downloadUpdate.mockReset().mockResolvedValue([])
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it.each(['before restart', 'during the window save'])(
  'holds an automatic restart for backend work that starts %s',
  async (when) => {
    let runningWork = when === 'before restart'
    const { installer, settings, preparation, status, available } = createUpdaterCollaborators()
    settings.connect({
      getAutomaticUpdateMode: () => 'auto',
      getAutoRestartAfterUpdateWhenIdle: () => true
    })
    available.offer('2.0.0')
    preparation.connect({
      createBackendCheck: () => ({
        read: async () => ({ runningWork, chatMove: false, wslMove: null }),
        assertConnected() {}
      })
    })
    vi.spyOn(preparation, 'prepareRenderer').mockImplementation(async () => {
      runningWork = true
      return true
    })

    await installer.run('automatic')

    expect(status.current).toMatchObject({
      state: 'downloaded',
      version: '2.0.0',
      automaticInstallHeld: true
    })
    expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  }
)

it('preserves default stay-downloaded behavior when opt-in is off and restarts when opted in and idle', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  const u = createUpdaterCollaborators()
  let optIn = false
  u.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => optIn
  })
  u.quitTimeInstall.setSupported(true)
  u.available.offer('2.0.0')
  u.available.beginDownload('2.0.0', true)
  u.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(u.status.current).toMatchObject({ state: 'downloaded', version: '2.0.0' })

  optIn = true
  u.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)
})

it('defers automatic restart while work is busy and retries once idle without duplicate timers', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  let runningWork = true
  const u = createUpdaterCollaborators()
  u.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  u.preparation.connect({
    createBackendCheck: () => ({
      read: async () => ({ runningWork, chatMove: false, wslMove: null }),
      assertConnected() {}
    })
  })
  u.quitTimeInstall.setSupported(true)
  u.available.offer('2.0.0')
  u.available.beginDownload('2.0.0', true)
  u.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)

  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(u.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })

  // Still busy at first retry: backs off without restarting.
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS + QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()

  // Work finishes: second retry (backed off 2x) installs cleanly.
  runningWork = false
  await vi.advanceTimersByTimeAsync(
    AUTO_RESTART_IDLE_RETRY_INITIAL_MS * 2 + QUIT_AND_INSTALL_DELAY_MS
  )
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)
})

it('ignores opt-in in notify/off modes, triggers on live toggle-on, and cancels only automatic requests on toggle-off', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  let mode: AutomaticUpdateMode = 'notify'
  let optIn = true
  let runningWork = true
  const u = createUpdaterCollaborators()
  u.settings.connect({
    getAutomaticUpdateMode: () => mode,
    getAutoRestartAfterUpdateWhenIdle: () => optIn
  })
  u.preparation.connect({
    createBackendCheck: () => ({
      read: async () => ({ runningWork, chatMove: false, wslMove: null }),
      assertConnected() {}
    })
  })
  u.quitTimeInstall.setSupported(true)
  u.available.offer('2.0.0')
  u.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()

  // Switching to auto with optIn=true requests restart for the already-downloaded update, defers on busy work.
  mode = 'auto'
  u.automaticIdleRestart.syncFromSettings()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(u.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })

  // Toggling optIn OFF cancels retry timer and clears automaticInstallHeld.
  optIn = false
  u.automaticIdleRestart.cancel()
  expect(u.status.current).toEqual({ state: 'downloaded', version: '2.0.0' })
  runningWork = false
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS * 4)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()

  // Toggling optIn ON then OFF during the 100ms handoff timer cancels automatic request cleanly.
  optIn = true
  u.automaticIdleRestart.syncFromSettings()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS / 2)
  optIn = false
  u.automaticIdleRestart.cancel()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS * 2)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()

  // Background check while downloaded retries when opted in and idle, without clobbering status.
  optIn = true
  runningWork = true
  u.checks.runInBackground()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(u.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })
  u.automaticIdleRestart.cancel()
  runningWork = false

  // Cancelling automatic restart preserves both queued manual and mandatory team-policy restarts.
  u.installs.request('manual')
  u.automaticIdleRestart.cancel()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(false, true)

  nativeMocks.quitAndInstall.mockReset()
  const team = createUpdaterCollaborators()
  const reqPolicy = { minimumVersion: '2.0.0', orgIds: ['org-1'] }
  team.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true,
    getTeamUpdatePolicy: () => reqPolicy
  })
  team.teamRules.pinApprovedFeed('https://example.test/v2.0.0', reqPolicy, ['v2.0.0'])
  team.available.offer('2.0.0')
  team.status.send({ state: 'downloaded', version: '2.0.0', requiredByTeam: true })
  vi.spyOn(team.requiredRestart, 'recordAttempt').mockResolvedValue(true)
  team.installs.request('team-policy')
  team.automaticIdleRestart.cancel()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)
})

it('routes live UpdaterSetup.applyAutomaticUpdatesSetting transitions for opt-in toggle and mode switches', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  let mode: AutomaticUpdateMode = 'auto'
  let optIn = false
  let runningWork = true
  const setup = new UpdaterSetup()
  setup.setupAutoUpdater(null, {
    getLastUpdateCheckAt: () => Date.now(),
    getAutomaticUpdateMode: () => mode,
    getAutoRestartAfterUpdateWhenIdle: () => optIn,
    createBackendCheck: () => ({
      read: async () => ({ runningWork, chatMove: false, wslMove: null }),
      assertConnected() {}
    })
  })
  setup.checkForUpdates()
  await vi.advanceTimersByTimeAsync(0)
  await Promise.resolve()
  nativeMocks.bus.emit('update-downloaded', { version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(setup.getUpdateStatus()).toMatchObject({ state: 'downloaded', version: '2.0.0' })

  // Live toggle ON while already downloaded requests automatic restart and defers on active work.
  optIn = true
  setup.applyAutomaticUpdatesSetting()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(setup.getUpdateStatus()).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })

  // Switching mode to notify cancels the pending automatic retry cleanly.
  mode = 'notify'
  setup.applyAutomaticUpdatesSetting()
  expect(setup.getUpdateStatus()).toMatchObject({ state: 'downloaded', version: '2.0.0' })
  expect(setup.getUpdateStatus()).not.toHaveProperty('automaticInstallHeld')
  runningWork = false
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS * 4)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()

  // Switching back to auto with optIn still true restarts now that work is idle.
  mode = 'auto'
  setup.applyAutomaticUpdatesSetting()
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)
})

it('skips unattended automatic restart on Windows Program Files installs and headless serve, while allowing per-user Windows installs', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  Object.defineProperty(process, 'execPath', {
    value: 'C:\\Program Files\\Orca\\Orca.exe',
    configurable: true
  })
  const winProtected = createUpdaterCollaborators()
  winProtected.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  winProtected.quitTimeInstall.setSupported(true)
  winProtected.available.offer('2.0.0')
  winProtected.available.beginDownload('2.0.0', true)
  winProtected.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()

  Object.defineProperty(process, 'execPath', {
    value: 'C:\\Users\\alice\\AppData\\Local\\Programs\\Orca\\Orca.exe',
    configurable: true
  })
  const winPerUser = createUpdaterCollaborators()
  winPerUser.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  winPerUser.quitTimeInstall.setSupported(true)
  winPerUser.available.offer('2.0.0')
  winPerUser.available.beginDownload('2.0.0', true)
  winPerUser.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)
  nativeMocks.quitAndInstall.mockReset()

  // Headless supervised serve stays untouched even with opt-in true.
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  const serve = createUpdaterCollaborators()
  serve.settings.connect({
    installMode: 'supervised-headless-serve',
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  serve.available.offer('2.0.0')
  serve.available.beginDownload('2.0.0', true)
  serve.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
})
