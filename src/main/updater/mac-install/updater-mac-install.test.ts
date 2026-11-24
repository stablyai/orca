import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import {
  MAC_DEFERRED_STAGING_TIMEOUT_MS,
  MAC_INTERACTIVE_STAGING_TIMEOUT_MS
} from '../lifecycle/updater-state'
import { beginMacUpdateDownload, isMacInstallerReady } from './updater-mac-install'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.272',
      quit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('./shipit-leftover-recovery', () => ({ prepareThisProcessShipItStaging: () => null }))
vi.mock('./macos-shipit-scheduling', () => ({ configureMacShipItScheduling: () => {} }))
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: [`v${version}`] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))

const version = '1.4.273'
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn(),
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version })
  },
  downloadUpdate: async () => []
})

afterEach(() => {
  vi.mocked(app.quit).mockClear()
  jsUpdater.setFeedURL.mockClear()
  vi.clearAllTimers()
  vi.useRealTimers()
  autoUpdater.removeAllListeners()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  jsUpdater.removeAllListeners()
  beginMacUpdateDownload()
})

it.runIf(process.platform === 'darwin')(
  'keeps a timed-out attempt as the only owner of native staging',
  async () => {
    // Keep the unrelated nudge fetch inside its startup cooldown.
    vi.useFakeTimers({ now: 0 })
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    jsUpdater.emit('update-downloaded', { version })
    vi.advanceTimersByTime(MAC_INTERACTIVE_STAGING_TIMEOUT_MS)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', version, retryable: false })

    updater.downloadUpdate()
    expect(updater.getUpdateStatus().state).toBe('error')
    expect(isMacInstallerReady(version)).toBe(false)

    autoUpdater.emit('update-downloaded')
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'downloaded',
      version,
      installOnQuit: true
    })

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    autoUpdater.emit('update-downloaded')
    expect(updater.getUpdateStatus()).toEqual({ state: 'downloading', version, percent: 0 })

    jsUpdater.emit('update-downloaded', { version })
    autoUpdater.emit('update-downloaded')
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'downloaded',
      version,
      installOnQuit: true
    })
  }
)

it.runIf(process.platform === 'darwin')(
  'keeps slow but healthy macOS staging in progress until Squirrel finishes',
  async () => {
    vi.useFakeTimers({ now: 0 })
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    updater.downloadUpdate()
    jsUpdater.emit('update-downloaded', { version })
    // A busy Mac took minutes to stage; that is progress, not a failed download.
    vi.advanceTimersByTime(Math.max(MAC_DEFERRED_STAGING_TIMEOUT_MS, 9 * 60 * 1000))
    expect(updater.getUpdateStatus()).toEqual({ state: 'downloading', version, percent: 100 })

    autoUpdater.emit('update-downloaded')
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloaded', version })
  }
)

async function startStaging(): Promise<UpdaterSetup> {
  vi.useFakeTimers({ now: 0 })
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
  updater.checkForUpdatesFromMenu()
  await vi.advanceTimersByTimeAsync(0)
  updater.downloadUpdate()
  jsUpdater.emit('update-downloaded', { version })
  return updater
}

// MacUpdater forwards a native failure to its own listeners before Orca's native listener runs.
function failNativeStaging(message: string): void {
  const error = new Error(message)
  jsUpdater.emit('error', error)
  autoUpdater.emit('error', error)
}

it.runIf(process.platform === 'darwin')(
  'shows macOS staging guidance at fifteen minutes, not before',
  async () => {
    const updater = await startStaging()
    vi.advanceTimersByTime(899_999)
    expect(updater.getUpdateStatus()).toEqual({ state: 'downloading', version, percent: 100 })

    vi.advanceTimersByTime(1)
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      version,
      retryable: false,
      messageCode: 'macStagingTimeout'
    })
  }
)

it.runIf(process.platform === 'darwin')(
  'refuses a build switch while macOS stages, then accepts it after a late native failure',
  async () => {
    const updater = await startStaging()
    vi.advanceTimersByTime(900_000)
    const pinnedFeedCalls = (): unknown[] =>
      jsUpdater.setFeedURL.mock.calls.filter(([options]) =>
        String((options as { url?: string }).url).includes('v1.4.274')
      )

    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.274' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pinnedFeedCalls()).toHaveLength(0)

    failNativeStaging('Could not locate update bundle')
    const failed = updater.getUpdateStatus()
    expect(failed).toEqual({
      state: 'error',
      failurePhase: 'download',
      version,
      message: 'Could not locate update bundle'
    })

    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.274' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pinnedFeedCalls()).toHaveLength(1)
  }
)

it.runIf(process.platform === 'darwin')(
  'retries the download after macOS staging fails late',
  async () => {
    const updater = await startStaging()
    vi.advanceTimersByTime(900_000)
    failNativeStaging('Could not locate update bundle')

    updater.downloadUpdate()
    expect(updater.getUpdateStatus()).toEqual({ state: 'downloading', version, percent: 0 })
  }
)

it.runIf(process.platform === 'darwin')(
  'still quits once when macOS staging fails after the user asked to quit',
  async () => {
    const updater = await startStaging()
    vi.advanceTimersByTime(3 * 60 * 1000)
    const quitEvent = { preventDefault: vi.fn(), defaultPrevented: false }
    app.emit('before-quit', quitEvent)
    expect(quitEvent.preventDefault).toHaveBeenCalledOnce()
    expect(app.quit).not.toHaveBeenCalled()

    vi.advanceTimersByTime(5_000)
    failNativeStaging('Could not locate update bundle')
    expect(app.quit).toHaveBeenCalledOnce()
    expect(updater.getUpdateStatus().state).toBe('error')

    const resumedQuit = { preventDefault: vi.fn(), defaultPrevented: false }
    app.emit('before-quit', resumedQuit)
    expect(resumedQuit.preventDefault).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(app.quit).toHaveBeenCalledOnce()
  }
)
