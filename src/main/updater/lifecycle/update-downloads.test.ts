import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor, shell } from 'electron'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import type * as LinuxUpdatePackageType from '../linux-package/linux-update-package-type'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { UpdaterSetup } from './updater-setup'
import { UpdateStatusPublisher } from './update-status-publisher'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'
import {
  clearTrackedLinuxPackageArtifact,
  clearTrackedLinuxPackageArtifactForOtherVersion
} from '../linux-package/linux-package-update-recovery'

const requireHere = createRequire(import.meta.url)

const feedState = {
  tags: ['v1.4.325'],
  perfTags: ['']
}

const feedUrls: string[] = []
const downloadUrls: string[] = []
let currentFeedUrl = ''
let nextDownloadFailure: Error | null = null
let linuxExternallyManagedHandler:
  | ((options?: { version?: string; isRoutineRelease?: boolean }) => Promise<boolean>)
  | null = null
let linuxPackageTypeOverride: LinuxUpdatePackageType.LinuxPackageType | null = null
let activeJsUpdater: unknown = null

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.324',
      quit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    shell: { showItemInFolder: vi.fn() }
  }
})
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('./electron-updater-proxy-session')
vi.mock('../electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => activeJsUpdater ?? jsUpdater
}))
vi.mock('../releases/updater-prerelease-feed', async (importOriginal) => ({
  ...(await importOriginal<typeof PrereleaseFeed>()),
  fetchNewerReleaseTagsWithReadiness: async (
    _version: string,
    _max: number,
    options: { releaseFilter?: 'perf' }
  ) => ({ state: 'ready', tags: options.releaseFilter ? feedState.perfTags : feedState.tags })
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../linux-package/linux-update-package-type', async (importOriginal) => {
  const actual = await importOriginal<typeof LinuxUpdatePackageType>()
  return {
    ...actual,
    getLinuxPackageType: () => linuxPackageTypeOverride ?? actual.getLinuxPackageType(),
    readLinuxPackageType: async () =>
      linuxPackageTypeOverride ?? (await actual.readLinuxPackageType()),
    getLinuxRootPackageType: () =>
      linuxPackageTypeOverride === 'deb' || linuxPackageTypeOverride === 'rpm'
        ? linuxPackageTypeOverride
        : linuxPackageTypeOverride !== null
          ? null
          : actual.getLinuxRootPackageType(),
    isExternallyManagedLinuxInstall: (options?: { version?: string; isRoutineRelease?: boolean }) =>
      linuxExternallyManagedHandler
        ? linuxExternallyManagedHandler(options)
        : actual.isExternallyManagedLinuxInstall(options)
  }
})

const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: (options: { url: string }) => {
    currentFeedUrl = options.url
    feedUrls.push(options.url)
  },
  checkForUpdates: async () => {
    const match = currentFeedUrl.match(/\/download\/v([^/]+)$/)
    const version = match?.[1] ?? '1.4.325'
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version })
  },
  downloadUpdate: async () => {
    downloadUrls.push(currentFeedUrl)
    if (nextDownloadFailure) {
      const error = nextDownloadFailure
      nextDownloadFailure = null
      jsUpdater.emit('error', error)
      throw error
    }
    return []
  },
  quitAndInstall: vi.fn()
})

const originalPlatform = process.platform
let updater: UpdaterSetup

const releaseUrl = (version: string): string =>
  `https://github.com/stablyai/orca/releases/download/v${version}`

// electron-updater's own text for a missing file; it carries no error code.
const missingFile = (version: string): string =>
  `Cannot download "${releaseUrl(version)}/Orca-arm64-mac.zip", status 404: `

async function failDownload(message: string): Promise<void> {
  nextDownloadFailure = new Error(message)
  updater.downloadUpdate()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'error', failurePhase: 'download' })
}

async function flushAsync(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0)
  await Promise.resolve()
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(async () => {
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  vi.useFakeTimers({ now: 0 })
  feedState.tags = ['v1.4.325']
  feedUrls.length = 0
  downloadUrls.length = 0
  currentFeedUrl = ''
  nextDownloadFailure = null
  linuxExternallyManagedHandler = null
  linuxPackageTypeOverride = null
  activeJsUpdater = null

  updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
  updater.checkForUpdatesFromMenu()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.325' })
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  for (const emitter of [autoUpdater, app, powerMonitor, jsUpdater]) {
    emitter.removeAllListeners()
  }
  vi.unstubAllEnvs()
  vi.clearAllMocks()
  clearTrackedLinuxPackageArtifact()
  clearTrackedLinuxPackageArtifactForOtherVersion('0.0.0')
  beginMacUpdateDownload()
  linuxPackageTypeOverride = null
  activeJsUpdater = null
  Object.defineProperty(process, 'platform', { value: originalPlatform })
})

it('re-checks the release feed on retry after a 404 so a newer release is offered', async () => {
  await failDownload(missingFile('1.4.325'))

  feedState.tags = ['v1.4.326']
  updater.downloadUpdate()
  await flushAsync()

  expect(downloadUrls).toEqual([releaseUrl('1.4.325')])
  expect(feedUrls.at(-1)).toBe(releaseUrl('1.4.326'))
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.326' })
})

it('stays on the perf channel when a perf offer is missing', async () => {
  feedState.perfTags = ['v1.4.327-rc.1.perf']
  updater.checkForUpdatesFromMenu({ includePrerelease: true, includePerfPrerelease: true })
  await flushAsync()
  await failDownload(missingFile('1.4.327-rc.1.perf'))

  feedState.perfTags = ['v1.4.327-rc.2.perf']
  updater.downloadUpdate()
  await flushAsync()

  expect(updater.getUpdateStatus()).toMatchObject({
    state: 'available',
    version: '1.4.327-rc.2.perf'
  })
})

it('does not swap a missing pinned build for the default release', async () => {
  updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.400' })
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.400' })
  await failDownload(missingFile('1.4.400'))
  await failDownload(missingFile('1.4.400'))

  updater.downloadUpdate()
  await flushAsync()

  expect(downloadUrls).toEqual(Array(3).fill(releaseUrl('1.4.400')))
})

it('keeps retrying the offered download directly after a network error', async () => {
  await failDownload('net::ERR_CONNECTION_RESET')

  updater.downloadUpdate()
  await flushAsync()

  expect(downloadUrls).toEqual([releaseUrl('1.4.325'), releaseUrl('1.4.325')])
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.325' })
})

it('handles repo-managed Linux offers, pinned retries after errors, and stale check races', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' })
  let [repoEnabled, deferRoutine] = [true, false]
  let resolveStale: ((v: boolean) => void) | null = null
  const st = () => updater.getUpdateStatus()
  const check = async (o?: Parameters<typeof updater.checkForUpdatesFromMenu>[0]) => {
    updater.checkForUpdatesFromMenu(o)
    await flushAsync()
  }
  const dl = async () => {
    updater.downloadUpdate()
    await flushAsync()
  }
  const expectManual = (version: string) => {
    expect(st()).toMatchObject({ state: 'available', version })
    expect(st()).not.toHaveProperty('externallyManaged', true)
  }
  linuxExternallyManagedHandler = async (o) =>
    o?.isRoutineRelease && deferRoutine
      ? new Promise<boolean>((r) => {
          resolveStale = r
        })
      : Boolean(repoEnabled && o?.isRoutineRelease && o.version && !o.version.includes('-'))

  await check()
  expect(st()).toMatchObject({ state: 'available', version: '1.4.325', externallyManaged: true })
  await dl()
  expect(downloadUrls).toEqual([])
  expect(st()).toMatchObject({
    state: 'error',
    messageCode: 'linuxPackageExternallyManaged',
    retryable: false
  })

  repoEnabled = false
  await check()
  expectManual('1.4.325')

  // A stale routine check settling after a same-version pinned replacement must not clear it,
  // and retrying that pinned stable offer after an error restores the release feed must still work.
  deferRoutine = true
  updater.downloadUpdate()
  expect(resolveStale).not.toBeNull()

  repoEnabled = true
  await check({ channel: 'stable', targetTag: 'v1.4.325' })
  expectManual('1.4.325')
  resolveStale!(true)
  await flushAsync()
  expect(st()).toMatchObject({ state: 'available', version: '1.4.325' })

  await failDownload('net::ERR_CONNECTION_RESET')
  await failDownload('net::ERR_CONNECTION_RESET')
  await check({ channel: 'stable', targetTag: 'v1.4.400' })
  expectManual('1.4.400')
  await dl()
  const u325 = releaseUrl('1.4.325')
  expect(downloadUrls).toEqual([u325, u325, releaseUrl('1.4.400')])
  expect(st()).toMatchObject({ state: 'downloading', version: '1.4.400' })
})

it('reveals a suppressed offer when switching automatic updates to off after first failure', async () => {
  jsUpdater.removeAllListeners()
  let mode: 'auto' | 'off' = 'auto'
  const u = new UpdaterSetup()
  u.setupAutoUpdater(null, { getLastUpdateCheckAt: Date.now, getAutomaticUpdateMode: () => mode })
  nextDownloadFailure = new Error('net::ERR_CONNECTION_RESET')
  u.checkForUpdates()
  await flushAsync()
  const base = { state: 'available', version: '1.4.325', changelog: null }
  expect(u.getUpdateStatus()).toEqual({ ...base, automaticDownload: true })
  mode = 'off'
  u.applyAutomaticUpdatesSetting()
  expect(u.getUpdateStatus()).toEqual(base)
})

const itLinux = it.skipIf(originalPlatform !== 'linux')

itLinux(
  're-downloads damaged cached Linux deb or rpm packages on Retry Download and fresh restart while reusing intact cache',
  async () => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: 'linux' })
    linuxExternallyManagedHandler = async () => false
    type NativeLinuxUpdaterCtor = new (
      options: undefined,
      appAdapter: object
    ) => EventEmitter & {
      downloadedUpdateHelper: unknown
      httpExecutor: object
      logger: null
      autoDownload: boolean
      disableDifferentialDownload: boolean
    }
    const electronUpdater: {
      DebUpdater: NativeLinuxUpdaterCtor
      RpmUpdater: NativeLinuxUpdaterCtor
    } = requireHere('electron-updater')

    for (const packageType of ['deb', 'rpm'] as const) {
      clearTrackedLinuxPackageArtifact()
      clearTrackedLinuxPackageArtifactForOtherVersion('0.0.0')
      const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), `orca-linux-retry-${packageType}-`))
      try {
        const cacheRoot = path.join(tempRoot, 'cache')
        const pendingDir = path.join(cacheRoot, 'orca-updater', 'pending')
        const outsideDir = path.join(tempRoot, 'outside')
        await fsp.mkdir(pendingDir, { recursive: true })
        await fsp.mkdir(outsideDir, { recursive: true })
        vi.stubEnv('XDG_CACHE_HOME', cacheRoot)
        const appUpdateConfigPath = path.join(tempRoot, 'app-update.yml')
        await fsp.writeFile(appUpdateConfigPath, 'updaterCacheDirName: orca-updater\n')

        const payload = `valid ${packageType} package payload`
        const sha512 = createHash('sha512').update(payload).digest('base64')
        const fileName = `Orca-1.4.325.${packageType}`
        const cachedPackagePath = path.join(pendingDir, fileName)
        const manifest = [
          'version: 1.4.325',
          'files:',
          `  - url: ${fileName}`,
          `    sha512: ${sha512}`,
          `path: ${fileName}`,
          `sha512: ${sha512}`,
          "releaseDate: '2026-12-30T00:00:00.000Z'"
        ].join('\n')

        const createHarness = (allowFetchInitial: boolean) => {
          let allowFetch = allowFetchInitial
          const UpdaterCtor =
            packageType === 'deb' ? electronUpdater.DebUpdater : electronUpdater.RpmUpdater
          const nativeUpdater = new UpdaterCtor(undefined, {
            version: '1.4.324',
            name: 'Orca',
            isPackaged: true,
            appUpdateConfigPath,
            userDataPath: tempRoot,
            baseCachePath: cacheRoot,
            whenReady: async () => {}
          })
          nativeUpdater.httpExecutor = {
            request: async () => manifest,
            download: async (_url: URL, destination: string) => {
              if (!allowFetch) {
                throw new Error('Unexpected network fetch when cached package should be reused')
              }
              await fsp.writeFile(destination, payload)
              return destination
            }
          }
          nativeUpdater.logger = null
          nativeUpdater.autoDownload = false
          nativeUpdater.disableDifferentialDownload = true

          linuxPackageTypeOverride = packageType
          activeJsUpdater = nativeUpdater
          vi.mocked(shell.showItemInFolder).mockClear()

          const statusWaiters: {
            predicate: (status: UpdateStatus) => boolean
            resolve: (status: UpdateStatus) => void
          }[] = []
          const originalSend = UpdateStatusPublisher.prototype.send
          const sendSpy = vi
            .spyOn(UpdateStatusPublisher.prototype, 'send')
            .mockImplementation(function (this: UpdateStatusPublisher, nextStatus, options) {
              originalSend.call(this, nextStatus, options)
              const published = this.current
              for (let i = statusWaiters.length - 1; i >= 0; i -= 1) {
                if (statusWaiters[i].predicate(published)) {
                  const [waiter] = statusWaiters.splice(i, 1)
                  waiter.resolve(published)
                }
              }
            })

          const linuxUpdater = new UpdaterSetup()
          linuxUpdater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })

          const waitForNextStatus = (
            predicate: (status: UpdateStatus) => boolean
          ): Promise<UpdateStatus> =>
            new Promise((resolve) => {
              statusWaiters.push({ predicate, resolve })
            })

          return {
            nativeUpdater,
            linuxUpdater,
            setAllowFetch: (next: boolean) => {
              allowFetch = next
            },
            waitForNextStatus,
            dispose: () => {
              sendSpy.mockRestore()
            }
          }
        }

        // Fresh restart with null downloadedUpdateHelper and no retained artifact:
        // an empty directory at the package name must be cleared on attempt 1 (no EISDIR).
        await fsp.mkdir(cachedPackagePath)
        await fsp.writeFile(
          path.join(pendingDir, 'update-info.json'),
          JSON.stringify({ fileName, sha512 })
        )
        const restartHarness = createHarness(true)
        try {
          expect(restartHarness.nativeUpdater.downloadedUpdateHelper).toBeNull()

          const restartAvailable = restartHarness.waitForNextStatus((s) => s.state === 'available')
          restartHarness.linuxUpdater.checkForUpdatesFromMenu()
          expect(await restartAvailable).toMatchObject({ state: 'available', version: '1.4.325' })

          const restartManual = restartHarness.waitForNextStatus(
            (s) => s.state === 'error' && s.messageCode === 'linuxPackageManualInstall'
          )
          restartHarness.linuxUpdater.downloadUpdate()
          expect(await restartManual).toMatchObject({
            state: 'error',
            messageCode: 'linuxPackageManualInstall',
            recovery: { kind: 'linux-package-install', packageType, version: '1.4.325' }
          })
          expect(await fsp.readFile(cachedPackagePath, 'utf8')).toBe(payload)
          await restartHarness.linuxUpdater.showLinuxPackage()
          expect(shell.showItemInFolder).toHaveBeenLastCalledWith(cachedPackagePath)

          // Intact cached package is reused without triggering a network fetch.
          restartHarness.setAllowFetch(false)
          const reused = restartHarness.waitForNextStatus(
            (s) => s.state === 'error' && s.messageCode === 'linuxPackageManualInstall'
          )
          restartHarness.linuxUpdater.downloadUpdate()
          expect(await reused).toMatchObject({
            state: 'error',
            messageCode: 'linuxPackageManualInstall',
            recovery: { kind: 'linux-package-install', packageType, version: '1.4.325' }
          })
          expect(await fsp.readFile(cachedPackagePath, 'utf8')).toBe(payload)

          // Tamper with the cached package on disk, then trigger recovery validation.
          await fsp.writeFile(cachedPackagePath, 'damaged package bytes')
          await expect(
            restartHarness.linuxUpdater.getLinuxPackageInstallInstructions()
          ).rejects.toBeInstanceOf(Error)
          expect(restartHarness.linuxUpdater.getUpdateStatus()).toMatchObject({
            state: 'error',
            messageCode: 'linuxPackageHashMismatch',
            version: '1.4.325'
          })
          await expect(fsp.lstat(cachedPackagePath)).rejects.toMatchObject({ code: 'ENOENT' })

          // Retry Download must re-download and restore valid bytes instead of reusing the tampered file.
          restartHarness.setAllowFetch(true)
          const afterTamper = restartHarness.waitForNextStatus(
            (s) => s.state === 'error' && s.messageCode === 'linuxPackageManualInstall'
          )
          restartHarness.linuxUpdater.downloadUpdate()
          expect(await afterTamper).toMatchObject({
            state: 'error',
            messageCode: 'linuxPackageManualInstall',
            recovery: { kind: 'linux-package-install', packageType, version: '1.4.325' }
          })
          expect(await fsp.readFile(cachedPackagePath, 'utf8')).toBe(payload)

          // Direct download retry with a silently corrupted file on disk also evicts and restores valid bytes.
          await fsp.writeFile(cachedPackagePath, 'silently corrupted bytes')
          const afterSilentCorruption = restartHarness.waitForNextStatus(
            (s) => s.state === 'error' && s.messageCode === 'linuxPackageManualInstall'
          )
          restartHarness.linuxUpdater.downloadUpdate()
          await afterSilentCorruption
          expect(await fsp.readFile(cachedPackagePath, 'utf8')).toBe(payload)

          // Symlink replacement inside pending is unlinked without touching its outside target.
          const outsideTarget = path.join(outsideDir, `keep.${packageType}`)
          await fsp.writeFile(outsideTarget, payload)
          await fsp.unlink(cachedPackagePath)
          await fsp.symlink(outsideTarget, cachedPackagePath)
          await expect(restartHarness.linuxUpdater.showLinuxPackage()).rejects.toBeInstanceOf(Error)
          expect(restartHarness.linuxUpdater.getUpdateStatus()).toMatchObject({
            state: 'error',
            messageCode: 'linuxPackageNotRegular',
            version: '1.4.325'
          })
          await expect(fsp.lstat(cachedPackagePath)).rejects.toMatchObject({ code: 'ENOENT' })
          expect(await fsp.readFile(outsideTarget, 'utf8')).toBe(payload)

          const afterSymlink = restartHarness.waitForNextStatus(
            (s) => s.state === 'error' && s.messageCode === 'linuxPackageManualInstall'
          )
          restartHarness.linuxUpdater.downloadUpdate()
          await afterSymlink
          expect((await fsp.lstat(cachedPackagePath)).isFile()).toBe(true)
          expect((await fsp.lstat(cachedPackagePath)).isSymbolicLink()).toBe(false)
          expect(await fsp.readFile(cachedPackagePath, 'utf8')).toBe(payload)
          expect(await fsp.readFile(outsideTarget, 'utf8')).toBe(payload)

          // Non-empty directory obstruction must fail with a recoverable download error without calling downloadUpdate or deleting nested files.
          await fsp.unlink(cachedPackagePath)
          await fsp.mkdir(cachedPackagePath)
          const nestedKeep = path.join(cachedPackagePath, 'keep.txt')
          await fsp.writeFile(nestedKeep, 'do not delete')
          restartHarness.setAllowFetch(false)
          const obstructed = restartHarness.waitForNextStatus(
            (s) => s.state === 'error' && s.failurePhase === 'download'
          )
          restartHarness.linuxUpdater.downloadUpdate()
          expect(await obstructed).toMatchObject({
            state: 'error',
            failurePhase: 'download'
          })
          expect((await fsp.lstat(cachedPackagePath)).isDirectory()).toBe(true)
          expect(await fsp.readFile(nestedKeep, 'utf8')).toBe('do not delete')
        } finally {
          restartHarness.dispose()
        }
      } finally {
        clearTrackedLinuxPackageArtifact()
        clearTrackedLinuxPackageArtifactForOtherVersion('0.0.0')
        await fsp.rm(tempRoot, { recursive: true, force: true })
      }
    }
  }
)

itLinux(
  'bypasses native downloadUpdate on read-only Linux updater alias reuse and preserves sibling blockmap and pending files',
  async () => {
    vi.useRealTimers()
    Object.defineProperty(process, 'platform', { value: 'linux' })
    linuxExternallyManagedHandler = async () => false
    type NativeDebUpdaterCtor = new (
      options: undefined,
      appAdapter: object
    ) => EventEmitter & {
      downloadedUpdateHelper: unknown
      httpExecutor: object
      logger: null
      autoDownload: boolean
      disableDifferentialDownload: boolean
      downloadUpdate: (...args: unknown[]) => Promise<string[]>
    }
    const { DebUpdater }: { DebUpdater: NativeDebUpdaterCtor } = requireHere('electron-updater')

    const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'orca-linux-alias-handoff-'))
    try {
      const cacheRoot = path.join(tempRoot, 'cache')
      const siblingUpdaterDir = path.join(cacheRoot, 'other-updater')
      const siblingPendingDir = path.join(siblingUpdaterDir, 'pending')
      const aliasUpdaterDir = path.join(cacheRoot, 'orca-updater')
      await fsp.mkdir(siblingPendingDir, { recursive: true })
      await fsp.symlink(siblingUpdaterDir, aliasUpdaterDir)
      vi.stubEnv('XDG_CACHE_HOME', cacheRoot)

      const appUpdateConfigPath = path.join(tempRoot, 'app-update.yml')
      await fsp.writeFile(appUpdateConfigPath, 'updaterCacheDirName: orca-updater\n')

      const payload = 'valid deb package payload for read-only alias'
      const sha512 = createHash('sha512').update(payload).digest('base64')
      const fileName = 'Orca-1.4.325.deb'
      const siblingPackagePath = path.join(siblingPendingDir, fileName)
      const siblingInfoPath = path.join(siblingPendingDir, 'update-info.json')
      const siblingBlockmapPath = path.join(siblingUpdaterDir, 'current.blockmap')
      const siblingKeepPath = path.join(siblingPendingDir, 'keep.txt')

      await fsp.writeFile(siblingPackagePath, payload)
      await fsp.writeFile(siblingInfoPath, JSON.stringify({ fileName, sha512 }))
      await fsp.writeFile(siblingBlockmapPath, 'sibling-blockmap-bytes')
      await fsp.writeFile(siblingKeepPath, 'keep-sibling-pending')

      const makeManifest = (releaseNotes?: string): string =>
        [
          'version: 1.4.325',
          'files:',
          `  - url: ${fileName}`,
          `    sha512: ${sha512}`,
          `path: ${fileName}`,
          `sha512: ${sha512}`,
          ...(releaseNotes ? [`releaseNotes: '${releaseNotes}'`] : []),
          "releaseDate: '2026-12-30T00:00:00.000Z'"
        ].join('\n')

      const runFreshAliasSession = async (
        manifest: string,
        predicate: (status: UpdateStatus) => boolean
      ): Promise<{ status: UpdateStatus; downloadCalls: number; setup: UpdaterSetup }> => {
        clearTrackedLinuxPackageArtifact()
        clearTrackedLinuxPackageArtifactForOtherVersion('0.0.0')
        const nativeUpdater = new DebUpdater(undefined, {
          version: '1.4.324',
          name: 'Orca',
          isPackaged: true,
          appUpdateConfigPath,
          userDataPath: tempRoot,
          baseCachePath: cacheRoot,
          whenReady: async () => {}
        })
        nativeUpdater.httpExecutor = {
          request: async () => manifest,
          download: async () => {
            throw new Error('Offline transport must never be invoked through a read-only alias')
          }
        }
        nativeUpdater.logger = null
        nativeUpdater.autoDownload = false
        nativeUpdater.disableDifferentialDownload = false

        linuxPackageTypeOverride = 'deb'
        activeJsUpdater = nativeUpdater
        vi.mocked(shell.showItemInFolder).mockClear()

        const downloadSpy = vi.spyOn(nativeUpdater, 'downloadUpdate')
        const statusWaiters: {
          predicate: (status: UpdateStatus) => boolean
          resolve: (status: UpdateStatus) => void
        }[] = []
        const originalSend = UpdateStatusPublisher.prototype.send
        const sendSpy = vi
          .spyOn(UpdateStatusPublisher.prototype, 'send')
          .mockImplementation(function (this: UpdateStatusPublisher, nextStatus, options) {
            originalSend.call(this, nextStatus, options)
            const published = this.current
            for (let i = statusWaiters.length - 1; i >= 0; i -= 1) {
              if (statusWaiters[i].predicate(published)) {
                const [waiter] = statusWaiters.splice(i, 1)
                waiter.resolve(published)
              }
            }
          })

        const waitForStatus = (match: (status: UpdateStatus) => boolean): Promise<UpdateStatus> =>
          new Promise((resolve) => {
            statusWaiters.push({ predicate: match, resolve })
          })

        try {
          const setup = new UpdaterSetup()
          setup.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
          expect(nativeUpdater.disableDifferentialDownload).toBe(false)

          const available = waitForStatus((s) => s.state === 'available')
          setup.checkForUpdatesFromMenu()
          expect(await available).toMatchObject({ state: 'available', version: '1.4.325' })

          const settled = waitForStatus(predicate)
          setup.downloadUpdate()
          const status = await settled
          return { status, downloadCalls: downloadSpy.mock.calls.length, setup }
        } finally {
          sendSpy.mockRestore()
          downloadSpy.mockRestore()
        }
      }

      // 1. Intact cached package under read-only alias succeeds without calling native downloadUpdate()
      //    and preserves both other-updater/current.blockmap and other-updater/pending/keep.txt.
      const initialReuse = await runFreshAliasSession(
        makeManifest('Initial release notes'),
        (s) => s.state === 'error' && s.messageCode === 'linuxPackageManualInstall'
      )
      expect(initialReuse.downloadCalls).toBe(0)
      expect(initialReuse.status).toMatchObject({
        state: 'error',
        messageCode: 'linuxPackageManualInstall',
        recovery: { kind: 'linux-package-install', packageType: 'deb', version: '1.4.325' }
      })
      await initialReuse.setup.showLinuxPackage()
      expect(shell.showItemInFolder).toHaveBeenLastCalledWith(siblingPackagePath)
      expect(await fsp.readFile(siblingBlockmapPath, 'utf8')).toBe('sibling-blockmap-bytes')
      expect(await fsp.readFile(siblingKeepPath, 'utf8')).toBe('keep-sibling-pending')

      // 2. Same-version releaseNotes metadata change still reuses the verified package without
      //    invoking native downloadUpdate() (whose metadata mismatch would otherwise clear pending/).
      const changedNotesReuse = await runFreshAliasSession(
        makeManifest('Updated release notes for same version'),
        (s) => s.state === 'error' && s.messageCode === 'linuxPackageManualInstall'
      )
      expect(changedNotesReuse.downloadCalls).toBe(0)
      expect(changedNotesReuse.status).toMatchObject({
        state: 'error',
        messageCode: 'linuxPackageManualInstall',
        recovery: { kind: 'linux-package-install', packageType: 'deb', version: '1.4.325' }
      })
      expect(await fsp.readFile(siblingBlockmapPath, 'utf8')).toBe('sibling-blockmap-bytes')
      expect(await fsp.readFile(siblingKeepPath, 'utf8')).toBe('keep-sibling-pending')

      // 3. Corrupt package under read-only alias fails closed without calling native downloadUpdate()
      //    and leaves sibling blockmap, keep.txt, and the corrupt file untouched.
      await fsp.writeFile(siblingPackagePath, 'corrupted alias bytes')
      const corruptAlias = await runFreshAliasSession(
        makeManifest('Updated release notes for same version'),
        (s) => s.state === 'error' && s.failurePhase === 'download'
      )
      expect(corruptAlias.downloadCalls).toBe(0)
      expect(corruptAlias.status).toMatchObject({ state: 'error', failurePhase: 'download' })
      expect(await fsp.readFile(siblingPackagePath, 'utf8')).toBe('corrupted alias bytes')
      expect(await fsp.readFile(siblingBlockmapPath, 'utf8')).toBe('sibling-blockmap-bytes')
      expect(await fsp.readFile(siblingKeepPath, 'utf8')).toBe('keep-sibling-pending')

      // 4. Missing package under read-only alias fails closed without calling native downloadUpdate()
      //    and leaves sibling blockmap and keep.txt untouched.
      await fsp.unlink(siblingPackagePath)
      const missingAlias = await runFreshAliasSession(
        makeManifest('Updated release notes for same version'),
        (s) => s.state === 'error' && s.failurePhase === 'download'
      )
      expect(missingAlias.downloadCalls).toBe(0)
      expect(missingAlias.status).toMatchObject({ state: 'error', failurePhase: 'download' })
      expect(await fsp.readFile(siblingBlockmapPath, 'utf8')).toBe('sibling-blockmap-bytes')
      expect(await fsp.readFile(siblingKeepPath, 'utf8')).toBe('keep-sibling-pending')
    } finally {
      clearTrackedLinuxPackageArtifact()
      clearTrackedLinuxPackageArtifactForOtherVersion('0.0.0')
      await fsp.rm(tempRoot, { recursive: true, force: true })
    }
  }
)
