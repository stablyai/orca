import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import type { FetchNewerReleaseTagsResult } from '../releases/updater-prerelease-feed'
import { UPDATE_CHECK_SILENT_SETTLE_DELAY_MS } from './updater-state'

const { feed } = vi.hoisted(() => ({
  feed: {
    newer: vi.fn<() => Promise<FetchNewerReleaseTagsResult>>(),
    stable: vi.fn<() => Promise<string | null>>()
  }
}))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.4.261' }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))
vi.mock('../releases/updater-prerelease-feed', async (importOriginal) => ({
  ...(await importOriginal<typeof PrereleaseFeed>()),
  fetchNewerReleaseTagsWithReadiness: () => feed.newer()
}))
vi.mock('../releases/updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: async () => ({ tag: await feed.stable() })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))

// Fake electron-updater. By default it is inactive like AppImageUpdater without $APPIMAGE:
// the check resolves null and emits nothing.
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(async (): Promise<unknown> => null),
  downloadUpdate: vi.fn(async () => []),
  quitAndInstall: vi.fn()
})

const NOW = Date.UTC(2026, 10, 27, 12)
const original = {
  platform: process.platform,
  execPath: process.execPath,
  resourcesPath: process.resourcesPath,
  appImage: process.env.APPIMAGE,
  appDir: process.env.APPDIR
}
let root: string
let mountDir: string

type Launch = { appImage?: string; appDir?: string; insideMount?: boolean }

function setEnv(name: 'APPIMAGE' | 'APPDIR', value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name]
  } else {
    process.env[name] = value
  }
}

function defineProcessValue(key: 'platform' | 'execPath' | 'resourcesPath', value: string): void {
  Object.defineProperty(process, key, { value, configurable: true })
}

/** An AppImage-marked copy; `insideMount` puts this process's binary and resources under APPDIR. */
async function createUpdater(launch: Launch, options: { getUpdateDelayDays?: () => number } = {}) {
  const appDir = launch.insideMount ? mountDir : join(root, 'opt', 'stably-orca')
  const resourcesPath = join(appDir, 'resources')
  mkdirSync(resourcesPath, { recursive: true })
  writeFileSync(join(resourcesPath, 'package-type'), 'AppImage\n')
  defineProcessValue('execPath', join(appDir, 'orca-ide'))
  defineProcessValue('resourcesPath', resourcesPath)
  setEnv('APPIMAGE', launch.appImage)
  setEnv('APPDIR', launch.appDir ?? appDir)
  // The package-type caches are module state; each case needs a fresh classification.
  vi.resetModules()
  const { UpdaterSetup } = await import('./updater-setup')
  const updater = new UpdaterSetup()
  // A check recorded at the frozen clock keeps the startup background check from running.
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => NOW, ...options })
  return updater
}

const extracted: Launch = {}
const mounted = (): Launch => ({ appImage: join(root, 'orca-linux.AppImage'), insideMount: true })

/** Runs a check to completion: preflight, native launch, then the silent-settle grace period. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(UPDATE_CHECK_SILENT_SETTLE_DELAY_MS + 50)
}

type Updater = Awaited<ReturnType<typeof createUpdater>>

/** Build selection's launch sequence: its own attempt and a native check, with no release pin. */
async function launchUnpinnedCheck(updater: Updater): Promise<void> {
  updater['userInitiatedCheck'] = true
  updater['sendStatus']({ state: 'checking', userInitiated: true })
  const attemptId = updater['beginUpdateCheckAttempt']()
  updater['markUpdateCheckLaunched'](attemptId)
  await jsUpdater.checkForUpdates()
  updater['handleSettledUpdateCheckPromise'](attemptId)
}

// Load the updater graph during collection, outside per-test timeouts; cases only re-evaluate it.
await import('./updater-setup')

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  root = mkdtempSync(join(tmpdir(), 'orca-appimage-target-'))
  mountDir = join(root, 'tmp', '.mount_orca')
  defineProcessValue('platform', 'linux')
  feed.newer.mockReset().mockResolvedValue({ state: 'ready', tags: ['v1.4.280'] })
  feed.stable.mockReset().mockResolvedValue('v1.4.280')
  jsUpdater.checkForUpdates.mockReset().mockResolvedValue(null)
  jsUpdater.downloadUpdate.mockClear()
  jsUpdater.quitAndInstall.mockClear()
  jsUpdater.setFeedURL.mockClear()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  defineProcessValue('platform', original.platform)
  defineProcessValue('execPath', original.execPath)
  defineProcessValue('resourcesPath', original.resourcesPath)
  setEnv('APPIMAGE', original.appImage)
  setEnv('APPDIR', original.appDir)
  jsUpdater.removeAllListeners()
  rmSync(root, { recursive: true, force: true })
})

const installDir = (): string => join(root, 'opt', 'stably-orca')

describe('which AppImage copies can replace themselves', () => {
  it.each([
    ['unset', extracted],
    ['empty', { appImage: '' }],
    ['relative', { appImage: 'orca-linux.AppImage' }],
    [
      'inherited from another mount',
      { appImage: '/home/u/other.AppImage', appDir: '/tmp/.mount_x' }
    ]
  ])('reports manual update when $APPIMAGE is %s', async (_label, launch: Launch) => {
    const updater = await createUpdater(launch)

    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: false,
      reason: 'manual-service-update-required'
    })
    // Refused outright, never settled as "not available" by the inactive updater.
    expect(() => updater.checkForRemoteServerUpdate('runtime-1')).toThrow(
      'remote_update_manual_required'
    )
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  // An extracted tree's wrapper can set both variables; only the image's own layout counts.
  it.each([
    [
      '$APPDIR is a broad ancestor of the install',
      () => ({
        appImage: '/home/u/orca.AppImage',
        appDir: join(root, 'opt')
      })
    ],
    [
      '$APPIMAGE is the install tree itself',
      () => ({
        appImage: installDir(),
        appDir: installDir()
      })
    ],
    [
      '$APPIMAGE is a parent directory of the install',
      () => ({
        appImage: join(root, 'opt'),
        appDir: installDir()
      })
    ],
    [
      '$APPIMAGE sits inside the install tree',
      () => ({
        appImage: join(installDir(), 'orca.AppImage'),
        appDir: installDir()
      })
    ],
    [
      '$APPIMAGE names a directory',
      () => ({
        appImage: '/home/u/orca.AppImage/',
        appDir: installDir()
      })
    ],
    ["$APPIMAGE ends in a '.' segment", () => ({ appImage: '/home/u/orca.AppImage/.' })],
    ["$APPIMAGE ends in a '..' segment", () => ({ appImage: '/home/u/orca.AppImage/..' })]
  ])('treats an extracted install as not replaceable when %s', async (_label, launch) => {
    const updater = await createUpdater(launch())

    expect(updater.getRemoteServerUpdateSupport()).toMatchObject({
      automatic: false,
      reason: 'manual-service-update-required'
    })
  })

  it('keeps automatic updates for the mounted image, without probing the file', async () => {
    // The AppImage runtime names the running image; a later removal fails at install instead.
    const updater = await createUpdater({ ...mounted(), appImage: join(root, 'gone.AppImage') })

    expect(updater.getRemoteServerUpdateSupport()).toEqual({
      installMode: 'interactive',
      automatic: true,
      reason: 'available'
    })
  })
})

describe('local checks on a copy the updater cannot replace', () => {
  it('offers the release a menu check pinned, for the user to install, instead of "up to date"', async () => {
    const updater = await createUpdater(extracted)

    updater.checkForUpdatesFromMenu()
    await settle()

    expect(updater.getUpdateStatus()).toEqual({
      state: 'available',
      version: '1.4.280',
      changelog: null,
      externallyManaged: true,
      externallyManagedReason: 'appimage-not-replaceable'
    })
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(jsUpdater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('takes the same path for a scheduled background check', async () => {
    const updater = await createUpdater(extracted)

    updater.checkForUpdates()
    await settle()

    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'available',
      version: '1.4.280',
      externallyManagedReason: 'appimage-not-replaceable'
    })
    expect(jsUpdater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('still says "up to date" when the running version is the newest release', async () => {
    feed.newer.mockResolvedValue({ state: 'no-newer', tags: [] })
    feed.stable.mockResolvedValue('v1.4.261')
    const updater = await createUpdater(extracted)

    updater.checkForUpdatesFromMenu()
    await settle()

    expect(updater.getUpdateStatus()).toEqual({ state: 'not-available', userInitiated: true })
  })

  it('reports a failed release lookup as an error, never as "up to date" or a made-up version', async () => {
    feed.newer.mockResolvedValue({ state: 'unavailable', unavailableReason: 'feed', tags: [] })
    feed.stable.mockResolvedValue(null)
    const updater = await createUpdater(extracted)

    updater.checkForUpdatesFromMenu()
    await settle()

    const status = updater.getUpdateStatus()
    expect(status.state).toBe('error')
    expect(status).not.toHaveProperty('version')
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('never reuses an earlier check’s pin for a check that pinned nothing', async () => {
    const updater = await createUpdater(extracted)
    updater.checkForUpdatesFromMenu()
    await settle()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.280' })

    // A second attempt launched without a release pin (as build selection launches one) must not
    // settle on the first attempt's 1.4.280.
    await launchUnpinnedCheck(updater)
    await settle()

    expect(updater.getUpdateStatus()).toEqual({ state: 'not-available', userInitiated: true })
  })

  it.each([
    ['extracted', () => extracted],
    ['mounted', mounted]
  ])('holds a release inside the update delay the same way (%s)', async (_label, launch) => {
    feed.newer.mockResolvedValue({
      state: 'no-newer',
      tags: [],
      releaseDelay: {
        heldRelease: { tag: 'v1.4.280', version: '1.4.280', releasedAt: NOW - 86_400_000 },
        isTagOldEnough: () => false
      }
    })
    const updater = await createUpdater(launch(), { getUpdateDelayDays: () => 7 })

    updater.checkForUpdatesFromMenu()
    await settle()

    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'not-available',
      delayedUpdate: { version: '1.4.280', delayDays: 7 }
    })
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('leaves a replaceable AppImage on the native offer', async () => {
    jsUpdater.checkForUpdates.mockImplementation(async () => {
      jsUpdater.emit('checking-for-update')
      jsUpdater.emit('update-available', { version: '1.4.280' })
      return { updateInfo: { version: '1.4.280' } }
    })
    const updater = await createUpdater(mounted())

    updater.checkForUpdatesFromMenu()
    await settle()

    const status = updater.getUpdateStatus()
    expect(status).toMatchObject({ state: 'available', version: '1.4.280' })
    expect(status).not.toHaveProperty('externallyManaged')
  })
})

describe('explicit actions on a copy the updater cannot replace', () => {
  it('reports the chosen build for a manual install and keeps background checks running', async () => {
    const updater = await createUpdater(extracted)

    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.275' })
    await settle()

    expect(updater.getUpdateStatus()).toEqual({
      state: 'available',
      version: '1.4.275',
      changelog: null,
      externallyManaged: true,
      externallyManagedReason: 'appimage-not-replaceable'
    })
    // No feed repointed at the chosen build and no inactive check launched against it.
    expect(JSON.stringify(jsUpdater.setFeedURL.mock.calls)).not.toContain('v1.4.275')
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()

    // The release feed still owns background checks; a pin left behind would skip this one.
    updater.checkForUpdates()
    await settle()
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.280' })
  })

  it('ends a background check still in preflight when a chosen build is offered', async () => {
    let releasePreflight: (result: FetchNewerReleaseTagsResult) => void = () => {}
    feed.newer.mockReturnValueOnce(new Promise((resolve) => (releasePreflight = resolve)))
    const updater = await createUpdater(extracted)
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)

    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.275' })
    await settle()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.275' })
    releasePreflight({ state: 'ready', tags: ['v1.4.280'] })
    await settle()

    // A later menu check runs to a result instead of joining the displaced background check.
    updater.checkForUpdatesFromMenu()
    await settle()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.280' })
  })

  it('clears a dismissed chosen build, and offers it again when chosen again', async () => {
    const updater = await createUpdater(extracted)
    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.275' })
    await settle()

    updater.dismissAvailableUpdate()
    expect(updater.getUpdateStatus()).toEqual({ state: 'idle' })

    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.275' })
    await settle()
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'available',
      version: '1.4.275',
      externallyManagedReason: 'appimage-not-replaceable'
    })
  })

  it.each<[string, string, FetchNewerReleaseTagsResult]>([
    ['finds no newer release', 'v1.4.260', { state: 'no-newer', tags: [] }],
    ['offers the same version', 'v1.4.275', { state: 'ready', tags: ['v1.4.275'] }]
  ])(
    'clears a chosen build after a background check that %s',
    async (_label, chosenTag, releaseResult) => {
      const updater = await createUpdater(extracted)
      updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: chosenTag })
      await settle()
      // The background check still pins a release feed: the running 1.4.261 or the chosen tag.
      feed.newer.mockResolvedValue(releaseResult)
      feed.stable.mockResolvedValue('v1.4.261')

      updater.checkForUpdates()
      await settle()
      expect(updater.getUpdateStatus()).toMatchObject({
        state: 'available',
        version: chosenTag.slice(1),
        externallyManagedReason: 'appimage-not-replaceable'
      })

      updater.dismissAvailableUpdate()
      expect(updater.getUpdateStatus()).toEqual({ state: 'idle' })
    }
  )

  it('refuses a download requested over IPC with install-it-yourself guidance', async () => {
    const updater = await createUpdater(extracted)
    updater.checkForUpdatesFromMenu()
    await settle()

    updater.downloadUpdate()

    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      messageCode: 'appImageNotReplaceable',
      version: '1.4.280',
      retryable: false
    })
    expect(jsUpdater.downloadUpdate).not.toHaveBeenCalled()
  })

  it('refuses an install request through the same gate', async () => {
    const updater = await createUpdater(extracted)
    updater.checkForUpdatesFromMenu()
    await settle()

    updater.quitAndInstall('manual')
    await vi.advanceTimersByTimeAsync(5_000)

    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      messageCode: 'appImageNotReplaceable'
    })
    expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(updater.isQuittingForUpdate()).toBe(false)
  })
})
