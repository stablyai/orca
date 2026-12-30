import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { UpdaterSetup, type UpdaterSetupOptions } from '../lifecycle/updater-setup'
import { createUpdaterCollaborators } from '../updater-collaborators'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.324',
      quit: vi.fn(),
      exit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    BrowserWindow: { getAllWindows: () => [] },
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: ['v1.4.325'] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../update-blocked-marker', () => ({ reportUpdateBlockedMarker: async () => {} }))

const jsUpdater = Object.assign(new EventEmitter(), {
  autoDownload: false,
  allowDowngrade: false,
  disableDifferentialDownload: false,
  autoInstallOnAppQuit: false,
  autoRunAppAfterInstall: false,
  setFeedURL: () => {},
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version: '1.4.325' })
  },
  downloadUpdate: async () => [],
  quitAndInstall: vi.fn()
})

const originalPlatform = process.platform

function createWin32Updater(options: UpdaterSetupOptions = {}): UpdaterSetup {
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, {
    getLastUpdateCheckAt: () => Date.now(),
    ...options
  })
  return updater
}

describe('Windows UpdateInstaller silent flag', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    vi.useFakeTimers({ now: 0 })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    for (const emitter of [autoUpdater, app, powerMonitor, jsUpdater]) {
      emitter.removeAllListeners()
    }
    vi.clearAllMocks()
    Object.defineProperty(process, 'platform', { value: originalPlatform })
  })

  it('runs interactive Windows automatic updates non-silently so NSIS shows install progress and relaunches', async () => {
    const updater = createWin32Updater({ getAutomaticUpdateMode: () => 'auto' })
    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()

    jsUpdater.emit('update-downloaded', { version: '1.4.325' })
    expect(updater.quitAndInstall('automatic')).toEqual({ accepted: true })
    await vi.advanceTimersByTimeAsync(500)

    expect(jsUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(jsUpdater.quitAndInstall).toHaveBeenCalledWith(false, true)
  })

  it('keeps remote and supervised headless serve installs silent on Windows while team-policy desktop installs stay visible', async () => {
    const policy = { orgIds: ['org-1'], forceUpdates: true }
    const collaborators = createUpdaterCollaborators()
    collaborators.settings.connect({ getTeamUpdatePolicy: () => policy })
    collaborators.teamRules.pinApprovedFeed('https://example.invalid', policy, ['v1.4.325'])
    collaborators.available.offer('1.4.325')
    await collaborators.installer.run('team-policy')
    expect(jsUpdater.quitAndInstall).toHaveBeenLastCalledWith(false, true)

    jsUpdater.quitAndInstall.mockClear()
    const remote = createWin32Updater()
    remote.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    remote.downloadUpdate()
    jsUpdater.emit('update-downloaded', { version: '1.4.325' })
    expect(remote.quitAndInstall('remote')).toEqual({ accepted: true })
    await vi.advanceTimersByTimeAsync(500)
    expect(jsUpdater.quitAndInstall).toHaveBeenLastCalledWith(true, true)

    jsUpdater.quitAndInstall.mockClear()
    jsUpdater.removeAllListeners()
    const serve = createWin32Updater({
      installMode: 'supervised-headless-serve',
      getAutomaticUpdateMode: () => 'auto'
    })
    serve.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    serve.downloadUpdate()
    jsUpdater.emit('update-downloaded', { version: '1.4.325' })
    expect(serve.quitAndInstall('automatic')).toEqual({ accepted: true })
    await vi.advanceTimersByTimeAsync(500)
    expect(jsUpdater.quitAndInstall).toHaveBeenLastCalledWith(true, false)
  })
})
