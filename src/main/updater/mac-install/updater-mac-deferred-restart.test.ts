import { EventEmitter, once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as FsPromises from 'node:fs/promises'
import { createRequire, Module } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, powerMonitor } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ShipItProcessListing from '../../../shared/desktop-distribution/macos/shipit-process-listing'
import { releaseSessionsForInstaller } from '../lifecycle/updater-installer-session-release'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import { QUIT_AND_INSTALL_DELAY_MS } from '../lifecycle/updater-state'
import type { TeamUpdatePolicy } from '../releases/updater-release-policy'
import { armUpdateInstallExitWatchdog } from '../update-install-exit-watchdog'

const fault = vi.hoisted((): { call: 'access' | 'readdir' | null; code: string } => ({
  call: null,
  code: ''
}))
vi.mock('node:fs/promises', async (original) => {
  const real = await original<typeof FsPromises>()
  const failing = <Args extends unknown[], Result>(
    call: 'access' | 'readdir',
    run: (...args: Args) => Promise<Result>
  ) => {
    return async (...args: Args): Promise<Result> => {
      if (fault.call === call && String(args[0]).includes('com.stablyai.orca.ShipIt')) {
        throw Object.assign(new Error(fault.code), { code: fault.code })
      }
      return run(...args)
    }
  }
  return {
    ...real,
    access: failing('access', real.access),
    readdir: failing('readdir', (path: string) => real.readdir(path))
  }
})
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
vi.mock('../../../shared/desktop-distribution/macos/shipit-process-listing', async (original) => ({
  ...(await original<typeof ShipItProcessListing>()),
  listProcessCommands: async () => listProcesses()
}))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => library }))
vi.mock('../releases/updater-prerelease-feed', () => ({
  fetchNewerReleaseTagsWithReadiness: async () => ({ state: 'ready', tags: ['v1.1.0'] })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../nudges/nudge-campaign', () => ({ fetchNudge: async () => null }))
vi.mock('../updater-lifecycle-diagnostics', () => ({ recordUpdaterLifecycle: () => {} }))
vi.mock('../update-install-exit-watchdog')
vi.mock('../lifecycle/electron-updater-proxy-session')
vi.mock('../lifecycle/serve-supervisor-install-park')
vi.mock('../lifecycle/updater-installer-session-release')
vi.mock('./macos-shipit-job', () => ({ enableShipItJob: async () => {} }))
vi.mock('./macos-shipit-scheduling')
vi.mock('./macos-update-running-instances', () => ({
  getMacUpdateRunningInstances: async () => []
}))

const requireHere = createRequire(import.meta.url)
const electronId = createRequire(requireHere.resolve('electron-updater')).resolve('electron')
const SHIPIT_RUNNING =
  '/Applications/Orca.app/Contents/Frameworks/Squirrel.framework/Resources/ShipIt com.stablyai.orca.ShipIt /state'

/** Squirrel.Mac as MacUpdater sees it. Electron announces the quit inside quitAndInstall, before closing windows. */
class FakeSquirrel extends EventEmitter {
  prepares = 0
  installs = 0
  rejectsAtOnce = false
  private feed = { url: '', headers: {} }
  setFeedURL(feed: { url: string; headers: Record<string, string> }): void {
    this.feed = feed
  }
  checkForUpdates(): void {
    this.prepares += 1
    this.emit('asked')
  }
  quitAndInstall(): void {
    this.installs += 1
    this.emit('before-quit-for-update')
    if (this.rejectsAtOnce) {
      this.emit('error', new Error('rejected'))
    }
    this.emit('asked')
  }
  async finishPreparing(): Promise<void> {
    const offer = await (await fetch(this.feed.url, { headers: this.feed.headers })).json()
    this.emit('update-downloaded', {}, '', '', new Date(0), offer.url)
  }
}

type MacUpdater = EventEmitter & {
  logger: null
  checkForUpdates: () => Promise<unknown>
  downloadUpdate: () => Promise<unknown>
  updateDownloaded: (file: object, event: object) => Promise<unknown>
  closeServerIfExists: () => void
}
type ElectronUpdater = { MacUpdater: new (options: undefined, app: object) => MacUpdater }

let home: string
let cache: string
let coordination: string
let squirrel: FakeSquirrel
let library: MacUpdater
let orca: UpdaterSetup
let policy: TeamUpdatePolicy | undefined
let listProcesses: () => string | null
const { platform, execPath } = process

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'orca-mac-restart-'))
  cache = join(home, 'Library', 'Caches', 'com.stablyai.orca.ShipIt')
  coordination = join(home, 'Library', 'Application Support', 'orca', 'bundle-coordination')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  process.execPath = '/Applications/Orca.app/Contents/MacOS/Orca'
  vi.useFakeTimers({ now: 0, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.clearAllMocks()
  policy = undefined
  listProcesses = () => ''
  squirrel = new FakeSquirrel()
  // vi.mock cannot reach the installed library's own require('electron'), so swap Node's cache entry while it constructs.
  const previous = requireHere.cache[electronId]
  requireHere.cache[electronId] = Object.assign(new Module(electronId), {
    exports: { autoUpdater: squirrel }
  })
  try {
    const { MacUpdater }: ElectronUpdater = requireHere('electron-updater')
    library = new MacUpdater(undefined, { version: '1.0.0' })
  } finally {
    if (previous) {
      requireHere.cache[electronId] = previous
    } else {
      delete requireHere.cache[electronId]
    }
  }
  library.checkForUpdates = async () => {
    library.emit('checking-for-update')
    library.emit('update-available', { version: '1.1.0' })
  }
  library.downloadUpdate = () =>
    library.updateDownloaded(
      { url: new URL('https://example.invalid/Orca.zip'), info: { size: 1, sha512: 'same' } },
      { downloadedFile: 'Orca.zip', version: '1.1.0' }
    )
  orca = new UpdaterSetup()
  orca.setupAutoUpdater(null, {
    getTeamUpdatePolicy: () => policy,
    getLastUpdateCheckAt: Date.now
  })
  library.logger = null

  // macOS prepares 1.1.0, then a team policy arrives and the same update is downloaded again.
  const preparing = once(squirrel, 'asked')
  await download()
  await preparing
  await squirrel.finishPreparing()
  policy = { orgIds: ['team'], updateChannel: 'stable' }
  await download()
  expect([squirrel.prepares, squirrel.installs]).toEqual([1, 0])
})

afterEach(() => {
  fault.call = null
  library.closeServerIfExists()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  Object.defineProperty(process, 'platform', { value: platform })
  process.execPath = execPath
  rmSync(home, { recursive: true, force: true })
})

async function download(): Promise<void> {
  orca.checkForUpdatesFromMenu()
  await vi.advanceTimersByTimeAsync(0)
  const downloaded = once(library, 'update-downloaded')
  orca.downloadUpdate()
  await downloaded
}

async function restart(): Promise<void> {
  const asked = new Promise((resolve) => squirrel.once('asked', resolve))
  orca.quitAndInstall('manual')
  await vi.advanceTimersByTimeAsync(QUIT_AND_INSTALL_DELAY_MS)
  await asked
}

function leave(...names: ('ShipItState.plist' | 'update.abc')[]): void {
  mkdirSync(cache, { recursive: true })
  for (const name of names) {
    if (name === 'update.abc') {
      mkdirSync(join(cache, name))
      writeFileSync(join(cache, name, 'Orca'), '')
    } else {
      writeFileSync(join(cache, name), '{}')
    }
  }
}

const holdLock = (): void =>
  writeFileSync(join(coordination, 'install.lock'), JSON.stringify({ pid: process.pid }))

function expectCommits(times: number): void {
  expect(releaseSessionsForInstaller).toHaveBeenCalledTimes(times)
  expect(armUpdateInstallExitWatchdog).toHaveBeenCalledTimes(times)
}

function expectRecoverableReuse(): void {
  expect([squirrel.prepares, squirrel.installs]).toEqual([1, 1])
  squirrel.emit('error', new Error('Could not read update request'))
  expect(orca.getUpdateStatus().state).toBe('error')
  expectCommits(0)
}

it('commits once when a running ShipIt still holds a readable update', async () => {
  leave('ShipItState.plist', 'update.abc')
  listProcesses = () => SHIPIT_RUNNING
  await restart()
  expect([squirrel.prepares, squirrel.installs]).toEqual([1, 1])
  expectCommits(1)
})

it('does not commit a reuse the installer rejects at once, or carry its readiness forward', async () => {
  leave('ShipItState.plist', 'update.abc')
  listProcesses = () => SHIPIT_RUNNING
  squirrel.rejectsAtOnce = true
  await restart()
  expect(orca.getUpdateStatus().state).toBe('error')
  expectCommits(0)
  expect(orca.quitAndInstall('manual')).toEqual({ accepted: false, reason: 'version-mismatch' })

  squirrel.rejectsAtOnce = false
  listProcesses = () => null
  await download()
  await restart()
  expect([squirrel.prepares, squirrel.installs]).toEqual([1, 2])
  expectCommits(0)
})

describe('neither prepares nor commits when the prepared update is gone', () => {
  it.each<[string, () => void]>([
    ['the cache is missing', () => {}],
    ['cleanup removed it', () => leave('ShipItState.plist', 'update.abc')],
    [
      'cleanup removed it, then could not record its owner',
      () => {
        leave('ShipItState.plist', 'update.abc')
        rmSync(join(coordination, 'shipit-staging-owners'), { recursive: true })
        writeFileSync(join(coordination, 'shipit-staging-owners'), '')
      }
    ],
    [
      'only its folder is left and processes cannot be listed',
      () => {
        leave('update.abc')
        listProcesses = () => null
      }
    ],
    [
      'only its folder is left while ShipIt runs',
      () => {
        leave('update.abc')
        listProcesses = () => SHIPIT_RUNNING
      }
    ],
    [
      'another copy holds the lock after removing it',
      () => {
        leave('update.abc')
        holdLock()
      }
    ]
  ])('%s', async (_, arrange) => {
    arrange()
    await restart()
    expectRecoverableReuse()
  })
})

describe('reuses without committing when the update is not proven usable', () => {
  it.each<[string, () => void]>([
    ['another copy holds the lock', holdLock],
    [
      'cleanup fails before deleting anything',
      () => {
        rmSync(coordination, { recursive: true })
        writeFileSync(coordination, '')
      }
    ],
    [
      'the folder cannot be listed',
      () => Object.assign(fault, { call: 'readdir', code: 'EMFILE' })
    ],
    ...['EACCES', 'EMFILE', 'EIO'].map((code): [string, () => void] => [
      `checking the request fails with ${code}`,
      () => Object.assign(fault, { call: 'access', code })
    ])
  ])('%s', async (_, arrange) => {
    leave('ShipItState.plist', 'update.abc')
    listProcesses = () => SHIPIT_RUNNING
    arrange()
    await restart()
    expectRecoverableReuse()
  })
})

// Windows and root ignore these modes; the injected errors above cover the mapping there.
describe.skipIf(platform === 'win32' || process.getuid?.() === 0)('with real permissions', () => {
  it('reuses without committing when the request cannot be read', async () => {
    leave('ShipItState.plist', 'update.abc')
    listProcesses = () => SHIPIT_RUNNING
    chmodSync(join(cache, 'ShipItState.plist'), 0o000)
    await restart()
    expectRecoverableReuse()
  })

  it('neither prepares nor commits when cleanup removes the request but not the rest', async () => {
    leave('ShipItState.plist', 'update.abc')
    chmodSync(join(cache, 'update.abc'), 0o500)
    await restart()
    chmodSync(join(cache, 'update.abc'), 0o700)
    expectRecoverableReuse()
  })
})
