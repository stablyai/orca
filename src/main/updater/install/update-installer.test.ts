import { afterEach, expect, it, vi } from 'vitest'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import type { AutomaticUpdateMode } from '#shared/updater/automatic-update-mode'
import type * as MeteredNetwork from '../lifecycle/metered-network'
import type * as ServeSupervisorInstallPark from '../lifecycle/serve-supervisor-install-park'
import { ServeSupervisorParkCommitRefusedError } from '../lifecycle/serve-supervisor-install-park'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import { createUpdaterCollaborators } from '../updater-collaborators'
import {
  AUTO_RESTART_IDLE_RETRY_INITIAL_MS,
  QUIT_AND_INSTALL_DELAY_MS,
  setUpdaterOutcomeSink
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
  const parkServeSupervisorsForInstall = vi.fn<
    typeof ServeSupervisorInstallPark.parkServeSupervisorsForInstall
  >(async () => ({
    kind: 'parked'
  }))
  const commitServeSupervisorPark = vi.fn<
    typeof ServeSupervisorInstallPark.commitServeSupervisorPark
  >(async () => {})
  const getMacUpdateRunningInstances = vi.fn<() => Promise<number[]>>(async () => [])
  return {
    bus,
    quitAndInstall,
    downloadUpdate,
    checkForUpdates,
    parkServeSupervisorsForInstall,
    commitServeSupervisorPark,
    getMacUpdateRunningInstances
  }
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
vi.mock('../mac-install/macos-update-running-instances', () => ({
  getMacUpdateRunningInstances: () => nativeMocks.getMacUpdateRunningInstances()
}))
vi.mock('../mac-install/mac-browser-sidecar-recovery', () => ({
  recoverMacBrowserSidecars: async (_execPath: string, blockers: number[]) => blockers,
  describeMacUpdateBlockers: async (_execPath: string, pids: number[]) =>
    pids.map((pid) => ({ pid, kind: 'window' as const }))
}))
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
vi.mock('../lifecycle/serve-supervisor-install-park', async (importOriginal) => {
  const actual = await importOriginal<typeof ServeSupervisorInstallPark>()
  return {
    ...actual,
    commitServeSupervisorPark: (
      ...args: Parameters<typeof ServeSupervisorInstallPark.commitServeSupervisorPark>
    ) => nativeMocks.commitServeSupervisorPark(...args),
    parkServeSupervisorsForInstall: (
      ...args: Parameters<typeof ServeSupervisorInstallPark.parkServeSupervisorsForInstall>
    ) => nativeMocks.parkServeSupervisorsForInstall(...args),
    refreshDesktopRestartCommit: async () => {},
    releaseServeSupervisorPark: async () => {},
    serveInstallRefusalMessage: (result: { pids: number[] }) =>
      `Close the other Orca instances (${result.pids.join(', ')})`
  }
})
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
  setUpdaterOutcomeSink(null)
  nativeMocks.bus.removeAllListeners()
  nativeMocks.quitAndInstall.mockReset()
  nativeMocks.downloadUpdate.mockReset().mockResolvedValue([])
  nativeMocks.parkServeSupervisorsForInstall.mockReset().mockResolvedValue({ kind: 'parked' })
  nativeMocks.commitServeSupervisorPark.mockReset().mockResolvedValue(undefined)
  nativeMocks.getMacUpdateRunningInstances.mockReset().mockResolvedValue([])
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

it('retries automatic restarts held by macOS running instances while keeping manual errors', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  const outcomes: AppUpdateOutcome[] = []
  setUpdaterOutcomeSink((outcome) => outcomes.push(outcome))
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([4242])
  nativeMocks.parkServeSupervisorsForInstall.mockResolvedValue({
    kind: 'refused',
    reason: 'unregistered',
    pids: [4242]
  })

  const auto = createUpdaterCollaborators()
  auto.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  auto.quitTimeInstall.setSupported(true)
  auto.available.offer('2.0.0')
  auto.available.beginDownload('2.0.0', true)
  auto.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)

  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(auto.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })
  expect(outcomes).toContainEqual({
    stage: 'install',
    trigger: 'background',
    result: 'deferred',
    reason: 'running_instances'
  })

  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([])
  nativeMocks.parkServeSupervisorsForInstall.mockResolvedValue({ kind: 'parked' })
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS + QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)

  nativeMocks.quitAndInstall.mockReset()
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([4242])
  nativeMocks.parkServeSupervisorsForInstall.mockResolvedValue({
    kind: 'refused',
    reason: 'unregistered',
    pids: [4242]
  })
  const manual = createUpdaterCollaborators()
  manual.available.offer('2.0.0')
  manual.status.send({ state: 'downloaded', version: '2.0.0' })
  manual.installs.request('manual')
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(manual.status.current).toMatchObject({
    state: 'error',
    version: '2.0.0',
    retryAction: 'install',
    installBlock: { reason: 'running-instances', instances: [{ pid: 4242, kind: 'window' }] }
  })
})

it('retries automatic restarts held by a WSL move while keeping manual WSL move errors', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  let wslMove: 'move' | 'undo' | null = 'move'

  const auto = createUpdaterCollaborators()
  auto.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  auto.preparation.connect({
    createBackendCheck: () => ({
      read: async () => ({ runningWork: false, chatMove: false, wslMove }),
      assertConnected() {}
    })
  })
  auto.quitTimeInstall.setSupported(true)
  auto.available.offer('2.0.0')
  auto.available.beginDownload('2.0.0', true)
  auto.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)

  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(auto.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })

  wslMove = null
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS + QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)

  nativeMocks.quitAndInstall.mockReset()
  wslMove = 'move'
  const manual = createUpdaterCollaborators()
  manual.preparation.connect({
    createBackendCheck: () => ({
      read: async () => ({ runningWork: false, chatMove: false, wslMove }),
      assertConnected() {}
    })
  })
  manual.available.offer('2.0.0')
  manual.status.send({ state: 'downloaded', version: '2.0.0' })
  manual.installs.request('manual')
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(manual.status.current).toMatchObject({
    state: 'error',
    version: '2.0.0',
    retryAction: 'install'
  })
})

it('preserves an in-progress automatic install on manual restart while still cancelling on opt-out or queued timer', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })

  // 1) In-progress automatic install awaiting backend.read() + manual Restart click completes cleanly.
  let resolveRead!: (v: { runningWork: boolean; chatMove: boolean; wslMove: null }) => void
  let firstRead = true
  const inFlight = createUpdaterCollaborators()
  inFlight.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  inFlight.preparation.connect({
    createBackendCheck: () => ({
      read: () =>
        firstRead
          ? ((firstRead = false), new Promise((resolve) => (resolveRead = resolve)))
          : Promise.resolve({ runningWork: false, chatMove: false, wslMove: null }),
      assertConnected() {}
    })
  })
  inFlight.quitTimeInstall.setSupported(true)
  inFlight.available.offer('2.0.0')
  inFlight.available.beginDownload('2.0.0', true)
  inFlight.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(inFlight.handoff.isInProgress).toBe(true)

  expect(inFlight.installs.request('manual')).toEqual({ accepted: true, deferred: true })
  resolveRead({ runningWork: false, chatMove: false, wslMove: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(false, true)

  // 1b) Manual Restart during automatic backend.read() that reports runningWork: true still restarts
  // without aborting the renderer's prepared state, even if the user also disables the opt-in toggle.
  nativeMocks.quitAndInstall.mockReset()
  let busyOptIn = true
  let busyFirstRead = true
  let resolveBusyRead!: (v: { runningWork: boolean; chatMove: boolean; wslMove: null }) => void
  const inFlightBusy = createUpdaterCollaborators()
  const notifySpy = vi.spyOn(inFlightBusy.status, 'notifyWindow')
  inFlightBusy.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => busyOptIn
  })
  inFlightBusy.preparation.connect({
    createBackendCheck: () => ({
      read: () =>
        busyFirstRead
          ? ((busyFirstRead = false), new Promise((resolve) => (resolveBusyRead = resolve)))
          : Promise.resolve({ runningWork: true, chatMove: false, wslMove: null }),
      assertConnected() {}
    })
  })
  inFlightBusy.quitTimeInstall.setSupported(true)
  inFlightBusy.available.offer('2.0.0')
  inFlightBusy.available.beginDownload('2.0.0', true)
  inFlightBusy.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(inFlightBusy.handoff.isInProgress).toBe(true)

  expect(inFlightBusy.installs.request('manual')).toEqual({ accepted: true, deferred: true })
  busyOptIn = false
  inFlightBusy.automaticIdleRestart.syncFromSettings()
  resolveBusyRead({ runningWork: true, chatMove: false, wslMove: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(notifySpy).not.toHaveBeenCalledWith('updater:quitAndInstallAborted')
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(false, true)

  // 1c) Manual Restart arriving during automatic macOS preflight refusal promotes to manual park instead of holding.
  nativeMocks.quitAndInstall.mockReset()
  let resolveMacPark!: (v: ServeSupervisorInstallPark.ServeInstallParkResult) => void
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([5001])
  nativeMocks.parkServeSupervisorsForInstall
    .mockImplementationOnce(() => new Promise((resolve) => (resolveMacPark = resolve)))
    .mockResolvedValueOnce({ kind: 'parked' })
  const inFlightMac = createUpdaterCollaborators()
  const macNotifySpy = vi.spyOn(inFlightMac.status, 'notifyWindow')
  inFlightMac.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  inFlightMac.quitTimeInstall.setSupported(true)
  inFlightMac.available.offer('2.0.0')
  inFlightMac.available.beginDownload('2.0.0', true)
  inFlightMac.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(inFlightMac.handoff.isInProgress).toBe(true)

  expect(inFlightMac.installs.request('manual')).toEqual({ accepted: true, deferred: true })
  resolveMacPark({ kind: 'refused', reason: 'busy', pids: [5001] })
  await vi.advanceTimersByTimeAsync(0)
  expect(macNotifySpy).not.toHaveBeenCalledWith('updater:quitAndInstallAborted')
  expect(nativeMocks.parkServeSupervisorsForInstall).toHaveBeenLastCalledWith(
    process.execPath,
    [5001],
    expect.objectContaining({ allowParkSupervisors: true })
  )
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(false, true)
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([])
  nativeMocks.parkServeSupervisorsForInstall.mockReset().mockResolvedValue({ kind: 'parked' })

  // 2) Toggling opt-in OFF while awaiting backend.read() still cancels the in-progress automatic install.
  nativeMocks.quitAndInstall.mockReset()
  let optIn = true
  let resolveOptOutRead!: (v: { runningWork: boolean; chatMove: boolean; wslMove: null }) => void
  const optOut = createUpdaterCollaborators()
  optOut.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => optIn
  })
  optOut.preparation.connect({
    createBackendCheck: () => ({
      read: () => new Promise((resolve) => (resolveOptOutRead = resolve)),
      assertConnected() {}
    })
  })
  optOut.quitTimeInstall.setSupported(true)
  optOut.available.offer('2.0.0')
  optOut.available.beginDownload('2.0.0', true)
  optOut.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(optOut.handoff.isInProgress).toBe(true)

  optIn = false
  optOut.automaticIdleRestart.cancel()
  resolveOptOutRead({ runningWork: false, chatMove: false, wslMove: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(optOut.status.current).toMatchObject({ state: 'downloaded', version: '2.0.0' })

  // 3) Manual Restart while automatic install is still queued in the 1-tick requestTimer replaces it.
  const queued = createUpdaterCollaborators()
  queued.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  queued.preparation.connect({
    createBackendCheck: () => ({
      read: async () => ({ runningWork: true, chatMove: false, wslMove: null }),
      assertConnected() {}
    })
  })
  queued.quitTimeInstall.setSupported(true)
  queued.available.offer('2.0.0')
  queued.available.beginDownload('2.0.0', true)
  queued.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS / 2)
  expect(queued.handoff.isInProgress).toBe(false)

  expect(queued.installs.request('manual')).toEqual({ accepted: true })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(false, true)
})

it('disallows parking registered serve supervisors during automatic restarts while allowing manual restarts to park them', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([5001])
  nativeMocks.parkServeSupervisorsForInstall.mockImplementation(async (_exec, blockers, deps) =>
    deps.allowParkSupervisors === false
      ? { kind: 'refused', reason: 'busy', pids: blockers.length > 0 ? blockers : [5001] }
      : { kind: 'parked' }
  )

  const auto = createUpdaterCollaborators()
  auto.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  auto.quitTimeInstall.setSupported(true)
  auto.available.offer('2.0.0')
  auto.available.beginDownload('2.0.0', true)
  auto.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)

  expect(nativeMocks.parkServeSupervisorsForInstall).toHaveBeenCalledWith(
    process.execPath,
    [5001],
    expect.objectContaining({ allowParkSupervisors: false })
  )
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(auto.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })

  // Once no serve supervisor runs, retry succeeds.
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([])
  nativeMocks.parkServeSupervisorsForInstall.mockResolvedValue({ kind: 'parked' })
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS + QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)

  // Manual restart still permits parking registered serve supervisors.
  nativeMocks.quitAndInstall.mockReset()
  nativeMocks.parkServeSupervisorsForInstall.mockClear().mockResolvedValue({ kind: 'parked' })
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([5001])
  const manual = createUpdaterCollaborators()
  manual.available.offer('2.0.0')
  manual.status.send({ state: 'downloaded', version: '2.0.0' })
  manual.installs.request('manual')
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.parkServeSupervisorsForInstall).toHaveBeenCalledWith(
    process.execPath,
    [5001],
    expect.objectContaining({ allowParkSupervisors: true })
  )
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(false, true)
})

it('resumes automatic restart if re-enabled during a pending backend read or preflight hold, and stays cancelled if disabled again', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })

  // 1) Toggle OFF then ON while awaiting backend.read(): recovers once stale attempt settles.
  let optIn = true
  let firstRead = true
  let resolveRead!: (v: { runningWork: boolean; chatMove: boolean; wslMove: null }) => void
  const reEnabled = createUpdaterCollaborators()
  reEnabled.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => optIn
  })
  reEnabled.preparation.connect({
    createBackendCheck: () => ({
      read: () =>
        firstRead
          ? ((firstRead = false), new Promise((resolve) => (resolveRead = resolve)))
          : Promise.resolve({ runningWork: false, chatMove: false, wslMove: null }),
      assertConnected() {}
    })
  })
  reEnabled.quitTimeInstall.setSupported(true)
  reEnabled.available.offer('2.0.0')
  reEnabled.available.beginDownload('2.0.0', true)
  reEnabled.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(reEnabled.handoff.isInProgress).toBe(true)

  optIn = false
  reEnabled.automaticIdleRestart.syncFromSettings()
  optIn = true
  reEnabled.automaticIdleRestart.syncFromSettings()

  resolveRead({ runningWork: false, chatMove: false, wslMove: null })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)

  // 2) Rapid OFF -> ON -> OFF while awaiting backend.read(): stays cancelled with no restart.
  nativeMocks.quitAndInstall.mockReset()
  let rapidOptIn = true
  let resolveRapidRead!: (v: { runningWork: boolean; chatMove: boolean; wslMove: null }) => void
  const rapidOff = createUpdaterCollaborators()
  rapidOff.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => rapidOptIn
  })
  rapidOff.preparation.connect({
    createBackendCheck: () => ({
      read: () => new Promise((resolve) => (resolveRapidRead = resolve)),
      assertConnected() {}
    })
  })
  rapidOff.quitTimeInstall.setSupported(true)
  rapidOff.available.offer('2.0.0')
  rapidOff.available.beginDownload('2.0.0', true)
  rapidOff.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(rapidOff.handoff.isInProgress).toBe(true)

  rapidOptIn = false
  rapidOff.automaticIdleRestart.syncFromSettings()
  rapidOptIn = true
  rapidOff.automaticIdleRestart.syncFromSettings()
  rapidOptIn = false
  rapidOff.automaticIdleRestart.syncFromSettings()

  resolveRapidRead({ runningWork: false, chatMove: false, wslMove: null })
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS * 2)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(rapidOff.status.current).toEqual({
    state: 'downloaded',
    version: '2.0.0',
    automaticDownload: true
  })

  // 3) Toggle OFF then ON while awaiting macOS preflight that then refuses: keeps retrying.
  let preflightOptIn = true
  let resolvePreflight!: (v: ServeSupervisorInstallPark.ServeInstallParkResult) => void
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([5001])
  nativeMocks.parkServeSupervisorsForInstall.mockImplementationOnce(
    () => new Promise((resolve) => (resolvePreflight = resolve))
  )
  const preflightHold = createUpdaterCollaborators()
  preflightHold.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => preflightOptIn
  })
  preflightHold.quitTimeInstall.setSupported(true)
  preflightHold.available.offer('2.0.0')
  preflightHold.available.beginDownload('2.0.0', true)
  preflightHold.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)

  preflightOptIn = false
  preflightHold.automaticIdleRestart.syncFromSettings()
  preflightOptIn = true
  preflightHold.automaticIdleRestart.syncFromSettings()

  resolvePreflight({ kind: 'refused', reason: 'busy', pids: [5001] })
  await vi.advanceTimersByTimeAsync(0)
  expect(preflightHold.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })

  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([])
  nativeMocks.parkServeSupervisorsForInstall.mockResolvedValue({ kind: 'parked' })
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS + QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)
})

it('retries automatic restarts when macOS running-instance check fails while keeping manual and promoted errors', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  const outcomes: AppUpdateOutcome[] = []
  setUpdaterOutcomeSink((outcome) => outcomes.push(outcome))
  nativeMocks.getMacUpdateRunningInstances.mockRejectedValueOnce(new Error('osascript timeout'))

  const auto = createUpdaterCollaborators()
  const autoNotifySpy = vi.spyOn(auto.status, 'notifyWindow')
  auto.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  auto.quitTimeInstall.setSupported(true)
  auto.available.offer('2.0.0')
  auto.available.beginDownload('2.0.0', true)
  auto.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)

  expect(autoNotifySpy).toHaveBeenCalledWith('updater:quitAndInstallAborted')
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(auto.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })
  expect(outcomes).toContainEqual({
    stage: 'install',
    trigger: 'background',
    result: 'deferred',
    reason: 'running_instances'
  })

  // Next retry succeeds once the running-instance probe recovers.
  nativeMocks.getMacUpdateRunningInstances.mockResolvedValue([])
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS + QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)

  // Manual restart still surfaces the runningInstancesCheckFailed error.
  nativeMocks.quitAndInstall.mockReset()
  nativeMocks.getMacUpdateRunningInstances.mockRejectedValueOnce(new Error('osascript timeout'))
  const manual = createUpdaterCollaborators()
  manual.available.offer('2.0.0')
  manual.status.send({ state: 'downloaded', version: '2.0.0' })
  manual.installs.request('manual')
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(manual.status.current).toMatchObject({
    state: 'error',
    version: '2.0.0',
    retryAction: 'install',
    messageCode: 'runningInstancesCheckFailed'
  })

  // An automatic attempt promoted to manual while getMacUpdateRunningInstances is pending also surfaces the error.
  let rejectProbe!: (error: Error) => void
  nativeMocks.getMacUpdateRunningInstances.mockImplementationOnce(
    () => new Promise<number[]>((_resolve, reject) => (rejectProbe = reject))
  )
  const promoted = createUpdaterCollaborators()
  promoted.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  promoted.quitTimeInstall.setSupported(true)
  promoted.available.offer('2.0.0')
  promoted.available.beginDownload('2.0.0', true)
  promoted.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(promoted.installs.request('manual')).toEqual({ accepted: true, deferred: true })

  rejectProbe(new Error('osascript timeout'))
  await vi.advanceTimersByTimeAsync(0)
  expect(promoted.status.current).toMatchObject({
    state: 'error',
    version: '2.0.0',
    retryAction: 'install',
    messageCode: 'runningInstancesCheckFailed'
  })
})

it('retries automatic restarts when commitServeSupervisorPark refuses while keeping manual errors', async () => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  const outcomes: AppUpdateOutcome[] = []
  setUpdaterOutcomeSink((outcome) => outcomes.push(outcome))

  const makeCommitRefusal = (reason: 'probe_failed' | 'running_instances', pids: number[] = []) =>
    new ServeSupervisorParkCommitRefusedError(
      reason,
      'An Orca server started again before the install began.',
      pids
    )

  // 1) Automatic restart where final commit instance probe fails -> holds and retries.
  nativeMocks.commitServeSupervisorPark
    .mockRejectedValueOnce(makeCommitRefusal('probe_failed'))
    .mockRejectedValueOnce(makeCommitRefusal('running_instances', [7777]))
    .mockResolvedValueOnce(undefined)

  const auto = createUpdaterCollaborators()
  const autoNotifySpy = vi.spyOn(auto.status, 'notifyWindow')
  auto.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  auto.quitTimeInstall.setSupported(true)
  auto.available.offer('2.0.0')
  auto.available.beginDownload('2.0.0', true)
  auto.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)

  expect(autoNotifySpy).toHaveBeenCalledWith('updater:quitAndInstallAborted')
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(auto.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })
  expect(outcomes).toContainEqual({
    stage: 'install',
    trigger: 'background',
    result: 'deferred',
    reason: 'running_instances'
  })

  // First retry hits a late blocker at commit -> still holds and backs off.
  await vi.advanceTimersByTimeAsync(AUTO_RESTART_IDLE_RETRY_INITIAL_MS + QUIT_AND_INSTALL_DELAY_MS)
  expect(nativeMocks.quitAndInstall).not.toHaveBeenCalled()
  expect(auto.status.current).toMatchObject({
    state: 'downloaded',
    version: '2.0.0',
    automaticInstallHeld: true
  })

  // Second retry succeeds cleanly.
  await vi.advanceTimersByTimeAsync(
    AUTO_RESTART_IDLE_RETRY_INITIAL_MS * 2 + QUIT_AND_INSTALL_DELAY_MS
  )
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledTimes(1)
  expect(nativeMocks.quitAndInstall).toHaveBeenCalledWith(true, true)

  // 2) Manual restart where commitServeSupervisorPark refuses still publishes state: 'error'.
  nativeMocks.quitAndInstall.mockReset()
  nativeMocks.commitServeSupervisorPark.mockRejectedValueOnce(makeCommitRefusal('probe_failed'))
  const manual = createUpdaterCollaborators()
  manual.available.offer('2.0.0')
  manual.status.send({ state: 'downloaded', version: '2.0.0' })
  manual.installs.request('manual')
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(manual.status.current).toMatchObject({ state: 'error' })

  // 3) Automatic attempt promoted to manual during commit still publishes state: 'error'.
  let rejectCommit!: (error: Error) => void
  nativeMocks.commitServeSupervisorPark.mockImplementationOnce(
    () => new Promise<void>((_resolve, reject) => (rejectCommit = reject))
  )
  const promoted = createUpdaterCollaborators()
  promoted.settings.connect({
    getAutomaticUpdateMode: () => 'auto',
    getAutoRestartAfterUpdateWhenIdle: () => true
  })
  promoted.quitTimeInstall.setSupported(true)
  promoted.available.offer('2.0.0')
  promoted.available.beginDownload('2.0.0', true)
  promoted.downloads.publishProgress({ state: 'downloaded', version: '2.0.0' })
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  expect(promoted.installs.request('manual')).toEqual({ accepted: true, deferred: true })

  rejectCommit(makeCommitRefusal('running_instances', [7777]))
  await vi.advanceTimersByTimeAsync(0)
  expect(promoted.status.current).toMatchObject({ state: 'error' })
})
