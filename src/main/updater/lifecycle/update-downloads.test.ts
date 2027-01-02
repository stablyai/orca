import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import type * as ElectronUpdaterLoader from '../electron-updater-loader'
import type * as PrereleaseFeed from '../releases/updater-prerelease-feed'
import type * as LinuxUpdatePackageType from '../linux-package/linux-update-package-type'
import { UpdaterSetup } from './updater-setup'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'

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

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.324',
      quit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter()
  }
})
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
vi.mock('./electron-updater-proxy-session')
vi.mock('../electron-updater-loader', async (importOriginal) => ({
  ...(await importOriginal<typeof ElectronUpdaterLoader>()),
  loadElectronAutoUpdater: () => jsUpdater
}))
vi.mock('../releases/updater-latest-stable-release', () => ({
  fetchLatestStableReleaseTag: async () => ({ tag: null })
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
  vi.clearAllMocks()
  beginMacUpdateDownload()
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

it('does not drop a Linux retry when dismissAvailableUpdate arrives during the installability check', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' })
  let resolveInstallability: ((externallyManaged: boolean) => void) | null = null
  let deferCheck = false
  linuxExternallyManagedHandler = async () =>
    deferCheck
      ? new Promise<boolean>((resolve) => {
          resolveInstallability = resolve
        })
      : false

  updater.checkForUpdatesFromMenu()
  await flushAsync()
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.325' })

  await failDownload('net::ERR_CONNECTION_RESET')

  deferCheck = true
  updater.downloadUpdate()
  expect(resolveInstallability).not.toBeNull()

  updater.dismissAvailableUpdate()
  resolveInstallability!(false)
  await flushAsync()

  expect(downloadUrls).toEqual([releaseUrl('1.4.325'), releaseUrl('1.4.325')])
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.325' })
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

it('does not auto-check, auto-download, or deadline-restart while update settings or team rules are unknown, while honoring bans', async () => {
  jsUpdater.removeAllListeners()
  downloadUrls.length = 0
  let known = false
  const policy = {
    orgIds: ['org-1'] as const,
    forceUpdates: true,
    minimumVersion: '1.4.325',
    restartDeadlineHours: 24
  }
  const tempDir = mkdtempSync(join(tmpdir(), 'orca-req-update-'))
  try {
    let scopeReads = 0
    let onScopeRead: (() => void) | null = null
    const waitForRestartPlanning = (action: () => void): Promise<void> => {
      // verified() reads scope before disk I/O and again in refresh() right before checking deadlineHours().
      const targetReads = scopeReads + 2
      const settled = Promise.withResolvers<void>()
      onScopeRead = () => {
        if (scopeReads >= targetReads) {
          onScopeRead = null
          settled.resolve()
        }
      }
      action()
      return settled.promise
    }
    const u = new UpdaterSetup()
    u.setupAutoUpdater(null, {
      getLastUpdateCheckAt: () => 0,
      getAutomaticUpdateMode: () => 'auto',
      getTeamUpdatePolicy: () => policy,
      areAutomaticUpdatesKnown: () => known,
      teamRestart: {
        scope: () => {
          scopeReads += 1
          onScopeRead?.()
          return { file: join(tempDir, 'required-orca-update.json'), accountId: 'acct-1' }
        },
        hasWorkingAgents: () => false
      }
    })

    // Background check is suppressed while unknown, even under a forced team policy.
    feedUrls.length = 0
    u.checkForUpdates()
    await flushAsync()
    expect(feedUrls).toEqual([])
    expect(u.getUpdateStatus()).toEqual({ state: 'idle' })

    // Manual check still answers, but a required offer does not download by itself while unknown.
    u.checkForUpdatesFromMenu()
    await flushAsync()
    expect(u.getUpdateStatus()).toMatchObject({
      state: 'available',
      version: '1.4.325',
      requiredByTeam: true
    })
    expect(downloadUrls).toEqual([])

    // Manual download proceeds, but the downloaded required offer holds its team deadline restart.
    u.downloadUpdate()
    await flushAsync()
    expect(downloadUrls).toEqual([releaseUrl('1.4.325')])
    await waitForRestartPlanning(() => jsUpdater.emit('update-downloaded', { version: '1.4.325' }))
    await flushAsync()
    expect(u.getUpdateStatus()).toMatchObject({
      state: 'downloaded',
      version: '1.4.325',
      requiredByTeam: true
    })
    expect(u.getUpdateStatus()).not.toHaveProperty('teamRestart')
    expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()

    // A team ban still refuses manual checks even while settings/rules are incomplete.
    const banned = new UpdaterSetup()
    jsUpdater.removeAllListeners()
    banned.setupAutoUpdater(null, {
      getTeamUpdatePolicy: () => ({ orgIds: ['org-1'], disableUpdates: true }),
      areAutomaticUpdatesKnown: () => false
    })
    banned.checkForUpdatesFromMenu()
    await flushAsync()
    expect(banned.getUpdateStatus()).toMatchObject({
      state: 'error',
      messageCode: 'teamUpdatePolicy'
    })

    // Once live settings and team rules become known, applying settings resumes automation and plans the deadline.
    known = true
    await waitForRestartPlanning(() => u.applyAutomaticUpdatesSetting({ forceImmediate: true }))
    await flushAsync()
    expect(u.getUpdateStatus()).toMatchObject({
      state: 'downloaded',
      version: '1.4.325',
      requiredByTeam: true,
      teamRestart: { phase: 'ready' }
    })
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
})
