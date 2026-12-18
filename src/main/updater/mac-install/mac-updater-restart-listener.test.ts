import { EventEmitter, once } from 'node:events'
import { createRequire, Module } from 'node:module'
import type { Server } from 'node:http'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { releaseSessionsForInstaller } from '../lifecycle/updater-installer-session-release'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import {
  MAC_DEFERRED_STAGING_TIMEOUT_MS,
  QUIT_AND_INSTALL_DELAY_MS
} from '../lifecycle/updater-state'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.0.0' }),
    powerMonitor: new EventEmitter(),
    get autoUpdater() {
      return squirrel
    }
  }
})
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => updater }))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: [`v${offered}`] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../nudges/nudge-campaign', () => ({ fetchNudge: async () => null }))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: () => {} }))
vi.mock('../update-install-exit-watchdog')
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../lifecycle/serve-supervisor-install-park')
vi.mock('../lifecycle/updater-installer-session-release')
vi.mock('./macos-shipit-scheduling')
vi.mock('./macos-update-running-instances', () => ({
  getMacUpdateRunningInstances: async () => []
}))
vi.mock('./shipit-leftover-recovery', () => ({ prepareThisProcessShipItStaging: () => null }))

const requireHere = createRequire(import.meta.url)
const electronId = createRequire(requireHere.resolve('electron-updater')).resolve('electron')

/** Squirrel.Mac as MacUpdater sees it; each test emits the native result itself. */
class FakeSquirrel extends EventEmitter {
  installs = 0
  setFeedURL(): void {}
  checkForUpdates(): void {
    this.emit('preparing')
  }
  quitAndInstall(): void {
    this.installs += 1
  }
}

type MacUpdater = EventEmitter & {
  autoInstallOnAppQuit: boolean
  logger: null
  quitAndInstall: () => void
  checkForUpdates: () => Promise<unknown>
  downloadUpdate: () => Promise<unknown>
  server: Server
  updateDownloaded: (file: object, event: object) => Promise<unknown>
  closeServerIfExists: () => void
}
type ElectronUpdater = { MacUpdater: new (options: undefined, app: object) => MacUpdater }

let squirrel: FakeSquirrel
let updater: MacUpdater
let offered: string

// vi.mock cannot reach the installed library's own require('electron'), so swap Node's cache entry while it constructs.
beforeEach(() => {
  squirrel = new FakeSquirrel()
  const previous = requireHere.cache[electronId]
  requireHere.cache[electronId] = Object.assign(new Module(electronId), {
    exports: { autoUpdater: squirrel }
  })
  try {
    const library: ElectronUpdater = requireHere('electron-updater')
    updater = new library.MacUpdater(undefined, { version: '1.0.0' })
  } finally {
    if (previous) {
      requireHere.cache[electronId] = previous
    } else {
      delete requireHere.cache[electronId]
    }
  }
  updater.logger = null
})

const platform = process.platform
afterEach(() => {
  updater.closeServerIfExists()
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { value: platform })
})

/** Enters after the transfer, because doDownloadUpdate runs macOS sysctl. */
async function finishDownload({ prepareNow }: { prepareNow: boolean }): Promise<void> {
  updater.autoInstallOnAppQuit = prepareNow
  const announced = once(updater, 'update-downloaded')
  void updater.updateDownloaded(
    { url: new URL('https://example.invalid/Orca.zip'), info: { size: 1 } },
    { downloadedFile: 'Orca.zip' }
  )
  await announced
}

async function failRestart(): Promise<void> {
  await finishDownload({ prepareNow: false })
  updater.quitAndInstall()
  squirrel.emit('error', new Error('staging failed'))
}

it('does not install a later update after a failed Restart', async () => {
  await failRestart()

  await finishDownload({ prepareNow: true })
  squirrel.emit('update-downloaded')

  expect(squirrel.installs).toBe(0)
})

it('installs once when a retried Restart finishes preparing', async () => {
  await failRestart()

  await finishDownload({ prepareNow: false })
  updater.quitAndInstall()
  expect(squirrel.installs).toBe(0)
  squirrel.emit('update-downloaded')
  squirrel.emit('update-downloaded')

  expect(squirrel.installs).toBe(1)
})

it('refuses a Restart the team stopped allowing, then installs an approved update', async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  updater.checkForUpdates = async () => {
    updater.emit('checking-for-update')
    updater.emit('update-available', { version: offered })
  }
  updater.downloadUpdate = () =>
    updater.updateDownloaded(
      { url: new URL('https://example.invalid/Orca.zip'), info: { size: 1 } },
      { downloadedFile: 'Orca.zip', version: offered }
    )
  let policy: TeamUpdatePolicy = { orgIds: ['team'], updateChannel: 'stable' }
  let policyChanged = (): void => {}
  const orca = new UpdaterSetup()
  orca.setupAutoUpdater(null, {
    getTeamUpdatePolicy: () => policy,
    onTeamUpdatePolicyChanged: (listener) => (policyChanged = listener),
    getLastUpdateCheckAt: Date.now
  })
  updater.logger = null
  const setPolicy = (next: TeamUpdatePolicy): void => {
    policy = next
    policyChanged()
  }
  const listeners = (): number[] => [
    squirrel.listenerCount('update-downloaded'),
    squirrel.listenerCount('error')
  ]
  const idleListeners = listeners()
  const restartInto = async (version: string): Promise<void> => {
    offered = version
    orca.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    const downloaded = once(updater, 'update-downloaded')
    orca.downloadUpdate()
    await downloaded
    const preparing = once(squirrel, 'preparing')
    orca.quitAndInstall('manual')
    await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
    await preparing
  }
  const expectRefused = (): void => {
    squirrel.emit('update-downloaded')
    expect(squirrel.installs).toBe(0)
    expect(releaseSessionsForInstaller).not.toHaveBeenCalled()
    expect(orca.getUpdateStatus()).toMatchObject({
      state: 'error',
      messageCode: 'teamUpdatePolicy'
    })
    expect(listeners()).toEqual(idleListeners)
    expect(updater.server.listening).toBe(false)
  }

  await restartInto('1.1.0')
  setPolicy({ orgIds: ['team'], updateChannel: 'rc' })
  expectRefused()

  await restartInto('1.2.0')
  setPolicy({ orgIds: ['team'], disableUpdates: true })
  await vi.advanceTimersByTimeAsync(MAC_DEFERRED_STAGING_TIMEOUT_MS)
  expectRefused()

  setPolicy({ orgIds: ['team'], updateChannel: 'stable' })
  await vi.advanceTimersByTimeAsync(0)
  await restartInto('1.3.0')
  await vi.advanceTimersByTimeAsync(MAC_DEFERRED_STAGING_TIMEOUT_MS)
  squirrel.emit('update-downloaded')
  expect(squirrel.installs).toBe(1)
  expect(releaseSessionsForInstaller).toHaveBeenCalledTimes(1)
})
