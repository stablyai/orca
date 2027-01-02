import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import type * as ElectronUpdaterLoader from '../electron-updater-loader'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import { MAC_INTERACTIVE_STAGING_TIMEOUT_MS } from '../lifecycle/updater-state'
import { beginMacUpdateDownload } from './updater-mac-install'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      commandLine: { getSwitchValue: () => '' },
      getVersion: () => '1.0.0',
      quit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('./shipit-leftover-recovery', () => ({ prepareThisProcessShipItStaging: () => null }))
vi.mock('./macos-shipit-scheduling', () => ({ configureMacShipItScheduling: () => {} }))
vi.mock('../install/mac-install-preflight', () => ({ preflightMacInstall: async () => true }))
vi.mock('./macos-update-running-instances', () => ({
  getMacUpdateRunningInstances: async () => []
}))
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../electron-updater-loader', async (importOriginal) => ({
  ...(await importOriginal<typeof ElectronUpdaterLoader>()),
  loadElectronAutoUpdater: () => jsUpdater
}))
vi.mock('../releases/updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: async () => ({ tag: null })
}))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: ['v1.1.0'] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))

const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: () => {},
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version: '1.1.0' })
  },
  downloadUpdate: async () => [],
  quitAndInstall: vi.fn()
})
const squirrelIsReady = () => autoUpdater.emit('update-downloaded')
const platform = process.platform
let updater: UpdaterSetup

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  vi.useFakeTimers({ now: 0 })
  updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
  updater.checkForUpdatesFromMenu()
  await vi.advanceTimersByTimeAsync(0)
  updater.downloadUpdate()
  jsUpdater.emit('update-downloaded', { version: '1.1.0' })
  expect(updater.quitAndInstall('manual')).toEqual({ accepted: true, deferred: true })
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  for (const emitter of [autoUpdater, app, powerMonitor, jsUpdater]) {
    emitter.removeAllListeners()
  }
  vi.clearAllMocks()
  beginMacUpdateDownload()
  Object.defineProperty(process, 'platform', { value: platform })
})

it('installs a requested restart however long staging takes, instead of quitting for good', async () => {
  await vi.advanceTimersByTimeAsync(100_000)
  expect(app.quit).not.toHaveBeenCalled()

  squirrelIsReady()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(jsUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
})

it('still lets the user quit while a restart waits', async () => {
  await vi.advanceTimersByTimeAsync(60_000)
  const quit = { preventDefault: vi.fn() }
  app.emit('before-quit', quit)
  expect(quit.preventDefault).toHaveBeenCalledTimes(1)

  await vi.advanceTimersByTimeAsync(15_000)
  expect(app.quit).toHaveBeenCalledTimes(1)
  app.emit('before-quit', quit)
  expect(quit.preventDefault).toHaveBeenCalledTimes(1)
})

it('keeps waiting for the restart when it is asked for again after a quit', async () => {
  app.emit('before-quit', { preventDefault: vi.fn() })
  expect(updater.quitAndInstall('manual')).toEqual({ accepted: true, deferred: true })

  await vi.advanceTimersByTimeAsync(60_000)
  expect(app.quit).not.toHaveBeenCalled()
  squirrelIsReady()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(jsUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
})

it('keeps a waiting quit when staging is reported as stuck meanwhile', async () => {
  await vi.advanceTimersByTimeAsync(MAC_INTERACTIVE_STAGING_TIMEOUT_MS - 10_000)
  app.emit('before-quit', { preventDefault: vi.fn() })

  await vi.advanceTimersByTimeAsync(15_000)
  expect(updater.getUpdateStatus().state).toBe('error')
  expect(app.quit).toHaveBeenCalledTimes(1)
})

it('ends the waiting restart when Squirrel fails, so it cannot block the next one', () => {
  expect(updater.getInstallReadiness()).toEqual({ ok: false, reason: 'busy' })
  autoUpdater.emit('error', new Error('could not prepare'))
  expect(updater.getInstallReadiness()).not.toMatchObject({ reason: 'busy' })
})

it('keeps staging alive past two minutes and finishes a held restart when Squirrel completes', async () => {
  await vi.advanceTimersByTimeAsync(5 * 60 * 1000)
  expect(updater.getUpdateStatus()).toMatchObject({
    state: 'downloading',
    percent: 100,
    version: '1.1.0'
  })

  squirrelIsReady()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(jsUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
})

it('never restarts by surprise once staging was reported as stuck', async () => {
  await vi.advanceTimersByTimeAsync(MAC_INTERACTIVE_STAGING_TIMEOUT_MS)
  updater.dismissAvailableUpdate()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', retryable: false })

  squirrelIsReady()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloaded', version: '1.1.0' })
  expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()
  expect(app.quit).not.toHaveBeenCalled()
})

it('settles a late Squirrel failure after the staging timeout so Retry and Check work again', async () => {
  await vi.advanceTimersByTimeAsync(MAC_INTERACTIVE_STAGING_TIMEOUT_MS)
  expect(updater.getUpdateStatus()).toMatchObject({
    state: 'error',
    messageCode: 'macStagingTimeout',
    retryable: false
  })

  autoUpdater.emit('error', new Error('Code signature validation failed'))
  const settled = updater.getUpdateStatus()
  expect(settled).toMatchObject({
    state: 'error',
    failurePhase: 'download',
    message: 'Code signature validation failed'
  })
  expect('messageCode' in settled ? settled.messageCode : undefined).toBeUndefined()
  expect('retryable' in settled ? settled.retryable : undefined).toBeUndefined()

  updater.downloadUpdate()
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.1.0' })

  jsUpdater.emit('update-downloaded', { version: '1.1.0' })
  autoUpdater.emit('error', new Error('stopped'))
  updater.checkForUpdatesFromMenu()
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.1.0' })
})

it.each([
  ['reports an error', () => void jsUpdater.emit('error', new Error('could not start'))],
  [
    'throws',
    () => {
      throw new Error('could not start')
    }
  ]
])(
  'keeps the download retryable after its error is closed when the installer %s',
  async (_, fail) => {
    jsUpdater.quitAndInstall.mockImplementationOnce(fail)
    squirrelIsReady()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(jsUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus().state).toBe('error')

    updater.dismissAvailableUpdate()
    updater.downloadUpdate()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.1.0' })
  }
)
