import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import { UpdaterSetup } from '../lifecycle/updater-setup'
import { getLinuxPackageType } from '../linux-package/linux-update-package-type'
import { recordUpdaterLifecycle } from '../updater-lifecycle-diagnostics'
import type * as LinuxPackageTypeModule from '../linux-package/linux-update-package-type'
import type * as LifecycleDiagnosticsModule from '../updater-lifecycle-diagnostics'
import {
  MAC_DEFERRED_STAGING_TIMEOUT_MS,
  MAC_INTERACTIVE_STAGING_TIMEOUT_MS
} from '../lifecycle/updater-state'
import {
  beginMacUpdateDownload,
  isMacInstallerReady,
  isMacInstallRequested
} from './updater-mac-install'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getVersion: () => '1.4.272',
      quit: vi.fn()
    }),
    autoUpdater: new EventEmitter(),
    powerMonitor: new EventEmitter(),
    // Past the install commit the installer releases windows; the harness has none.
    BrowserWindow: { getAllWindows: () => [] }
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
// Install preflight leaves: the native instance registry, and process inspection of what it returns.
let runningInstances: number[] = []
vi.mock('./macos-update-running-instances', () => ({
  getMacUpdateRunningInstances: async () => runningInstances
}))
vi.mock('./mac-browser-sidecar-recovery', () => ({
  recoverMacBrowserSidecars: async (_executable: string, blockers: number[]) => blockers,
  describeMacUpdateBlockers: async (_executable: string, pids: number[]) =>
    pids.map((pid) => ({ pid, kind: 'unknown' }))
}))
vi.mock('../linux-package/linux-update-package-type', async (importOriginal) => {
  const actual = await importOriginal<typeof LinuxPackageTypeModule>()
  return { ...actual, getLinuxPackageType: vi.fn(actual.getLinuxPackageType) }
})
vi.mock('../updater-lifecycle-diagnostics', async (importOriginal) => {
  const actual = await importOriginal<typeof LifecycleDiagnosticsModule>()
  return { recordUpdaterLifecycle: vi.fn(actual.recordUpdaterLifecycle) }
})

const version = '1.4.273'
// The version the feed offers; an explicit older pin changes it for one test.
let offeredVersion = version
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn((_options: { url?: string }) => {}),
  checkForUpdates: async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version: offeredVersion })
  },
  downloadUpdate: vi.fn(async (): Promise<string[]> => []),
  // Production writes this when pinning or restoring the release feed.
  allowDowngrade: false,
  quitAndInstall: vi.fn()
})

afterEach(() => {
  offeredVersion = version
  runningInstances = []
  vi.mocked(recordUpdaterLifecycle).mockClear()
  jsUpdater.allowDowngrade = false
  vi.mocked(app.quit).mockClear()
  jsUpdater.setFeedURL.mockClear()
  jsUpdater.quitAndInstall.mockClear()
  jsUpdater.downloadUpdate.mockClear()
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

async function startStaging({ automatic = false } = {}): Promise<UpdaterSetup> {
  vi.useFakeTimers({ now: 0 })
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, {
    getLastUpdateCheckAt: () => Date.now(),
    getAutomaticUpdates: () => automatic
  })
  updater.checkForUpdatesFromMenu()
  await vi.advanceTimersByTimeAsync(0)
  updater.downloadUpdate(automatic)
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
      jsUpdater.setFeedURL.mock.calls.filter(([options]) => options.url?.includes('v1.4.274'))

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

function requestQuit(): { preventDefault: ReturnType<typeof vi.fn>; defaultPrevented: boolean } {
  const quitEvent = { preventDefault: vi.fn(), defaultPrevented: false }
  app.emit('before-quit', quitEvent)
  return quitEvent
}

const pinnedFeedCalls = (): unknown[] =>
  jsUpdater.setFeedURL.mock.calls.filter(([options]) => options.url?.includes('v1.4.274'))

// The ready status that continues a held Quit is marked, so neither the automatic publisher nor an earlier Update click installs.
describe.runIf(process.platform === 'darwin').each([
  { mode: 'automatic updates on', automatic: true },
  { mode: 'manual updates', automatic: false }
])('readiness ending a held Quit a window vetoes ($mode)', ({ automatic }) => {
  it('shows the ready update and starts no install', async () => {
    const updater = await startStaging({ automatic })
    vi.advanceTimersByTime(899_000)
    expect(requestQuit().preventDefault).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1_000)
    expect(updater.getUpdateStatus()).toMatchObject({ messageCode: 'macStagingTimeout' })

    vi.advanceTimersByTime(1_000)
    autoUpdater.emit('update-downloaded')
    // The mocked app.quit stands in for a Quit whose window close was vetoed: the app keeps running.
    expect(app.quit).toHaveBeenCalledOnce()
    const ready = updater.getUpdateStatus()
    expect(ready).toMatchObject({
      state: 'downloaded',
      version,
      installOnQuit: true,
      heldQuitContinued: true
    })
    expect(ready).not.toHaveProperty('installing')
    // No install preflight was queued, so the continued Quit is not vetoed.
    expect(requestQuit().preventDefault).not.toHaveBeenCalled()

    vi.advanceTimersByTime(60_000)
    expect(app.quit).toHaveBeenCalledOnce()
    expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()
    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.274' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pinnedFeedCalls()).toHaveLength(1)
  })
})

it.runIf(process.platform === 'darwin')(
  'still installs automatically on readiness when no Quit is held',
  async () => {
    const updater = await startStaging({ automatic: true })
    vi.advanceTimersByTime(901_000)
    autoUpdater.emit('update-downloaded')
    const ready = updater.getUpdateStatus()
    expect(ready).toMatchObject({ state: 'downloaded', version, installing: true })
    expect(ready).not.toHaveProperty('heldQuitContinued')
  }
)

// An explicitly selected older build stays admitted after Squirrel fails, so the card's Retry Download reaches it.
describe.runIf(process.platform === 'darwin').each([
  { when: 'before the deadline', failAt: 300_000 },
  { when: 'after the deadline', failAt: 902_000 }
])('an older pinned build whose staging fails $when', ({ failAt }) => {
  const olderVersion = '1.4.271'

  async function stageOlderPin(): Promise<UpdaterSetup> {
    vi.useFakeTimers({ now: 0 })
    const updater = new UpdaterSetup()
    updater.setupAutoUpdater(null, { getLastUpdateCheckAt: () => Date.now() })
    offeredVersion = olderVersion
    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: `v${olderVersion}` })
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: olderVersion })
    updater.downloadUpdate()
    jsUpdater.emit('update-downloaded', { version: olderVersion })
    vi.advanceTimersByTime(failAt)
    failNativeStaging('Could not locate update bundle')
    // A versioned, retryable download failure: the update card offers Retry Download, which calls download.
    expect(updater.getUpdateStatus()).toEqual({
      state: 'error',
      failurePhase: 'download',
      version: olderVersion,
      message: 'Could not locate update bundle'
    })
    return updater
  }

  it('admits Retry Download for the same target', async () => {
    const updater = await stageOlderPin()
    jsUpdater.downloadUpdate.mockClear()
    updater.downloadUpdate()
    expect(updater.getUpdateStatus()).toEqual({
      state: 'downloading',
      version: olderVersion,
      percent: 0
    })
    expect(jsUpdater.downloadUpdate).toHaveBeenCalledOnce()
  })

  it('returns a routine Check to the newer-only release feed', async () => {
    const updater = await stageOlderPin()
    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    expect(jsUpdater.allowDowngrade).toBe(false)
    expect(updater.getUpdateStatus()).not.toMatchObject({ state: 'available' })
  })
})

it.runIf(process.platform === 'darwin')(
  'retries a routine release download after Squirrel fails',
  async () => {
    const updater = await startStaging()
    vi.advanceTimersByTime(902_000)
    failNativeStaging('Could not locate update bundle')
    jsUpdater.downloadUpdate.mockClear()
    updater.downloadUpdate()
    expect(updater.getUpdateStatus()).toEqual({ state: 'downloading', version, percent: 0 })
    expect(jsUpdater.downloadUpdate).toHaveBeenCalledOnce()
  }
)

// A Restart delivered late (before or after the guidance deadline) waits for Squirrel; its failure retires it.
describe.runIf(process.platform === 'darwin').each([
  { when: 'before the deadline', restartAt: 899_000 },
  { when: 'after the deadline', restartAt: 901_000 }
])('a Restart delivered $when', ({ restartAt }) => {
  it('is retired by a native failure and leaves no install or quit behind', async () => {
    const updater = await startStaging()
    vi.advanceTimersByTime(restartAt)
    updater.quitAndInstall('manual')
    expect(isMacInstallRequested()).toBe(true)
    vi.advanceTimersByTime(902_000 - restartAt)
    expect(updater.getUpdateStatus()).toMatchObject({ messageCode: 'macStagingTimeout' })

    failNativeStaging('Could not locate update bundle')
    expect(isMacInstallRequested()).toBe(false)
    expect(updater.getUpdateStatus()).toEqual({
      state: 'error',
      failurePhase: 'download',
      version,
      message: 'Could not locate update bundle'
    })

    vi.advanceTimersByTime(60_000)
    expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()
    expect(app.quit).not.toHaveBeenCalled()
    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.274' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pinnedFeedCalls()).toHaveLength(1)
  })
})

it.runIf(process.platform === 'darwin')(
  'admits a Restart once Squirrel has staged the update',
  async () => {
    const updater = await startStaging()
    vi.advanceTimersByTime(901_000)
    autoUpdater.emit('update-downloaded')
    updater.quitAndInstall('manual')
    expect(isMacInstallRequested()).toBe(false)
    // The admitted install holds quits while its preflight runs.
    expect(requestQuit().preventDefault).toHaveBeenCalledOnce()
  }
)

// Squirrel still owns the attempt after a JS-side failure; the staging status (and its guidance) stays until a native result.
describe.runIf(process.platform === 'darwin').each([
  {
    source: 'error event',
    fail: (): void => {
      jsUpdater.emit('error', new Error('ZIP read failed'))
    }
  },
  { source: 'download promise rejection', fail: null }
])('a JS-only $source while Squirrel stages', ({ fail }) => {
  it('keeps the staging status and fence until the native result, then recovers', async () => {
    let rejectDownload: (error: Error) => void = () => {}
    if (!fail) {
      jsUpdater.downloadUpdate.mockImplementationOnce(
        () =>
          new Promise<string[]>((_resolve, reject) => {
            rejectDownload = reject
          })
      )
    }
    const updater = await startStaging()
    vi.advanceTimersByTime(60_000)
    if (fail) {
      fail()
    } else {
      rejectDownload(new Error('ZIP read failed'))
      await vi.advanceTimersByTimeAsync(0)
    }
    expect(updater.getUpdateStatus()).toEqual({ state: 'downloading', version, percent: 100 })
    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.274' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pinnedFeedCalls()).toHaveLength(0)

    vi.advanceTimersByTime(840_000)
    expect(updater.getUpdateStatus()).toMatchObject({ messageCode: 'macStagingTimeout' })

    failNativeStaging('Could not locate update bundle')
    expect(updater.getUpdateStatus()).toEqual({
      state: 'error',
      failurePhase: 'download',
      version,
      message: 'Could not locate update bundle'
    })
    updater.checkForUpdatesFromMenu({ channel: 'stable', targetTag: 'v1.4.274' })
    await vi.advanceTimersByTimeAsync(0)
    expect(pinnedFeedCalls()).toHaveLength(1)
  })
})

// A held ordinary Quit ends only on a native result or its 15 s fallback, on both sides of the guidance deadline.
describe.runIf(process.platform === 'darwin').each([
  { when: 'before the deadline', quitAt: 3 * 60_000 },
  { when: 'across the deadline', quitAt: 899_000 }
])('a Quit held $when', ({ quitAt }) => {
  async function holdQuit(): Promise<UpdaterSetup> {
    const updater = await startStaging()
    vi.advanceTimersByTime(quitAt)
    expect(requestQuit().preventDefault).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(2_000)
    return updater
  }

  function expectOneUpdaterContinuation(): void {
    expect(app.quit).toHaveBeenCalledOnce()
    expect(requestQuit().preventDefault).not.toHaveBeenCalled()
    vi.advanceTimersByTime(60_000)
    expect(app.quit).toHaveBeenCalledOnce()
  }

  it('resumes once when Squirrel reports a staging failure', async () => {
    const updater = await holdQuit()
    failNativeStaging('Could not locate update bundle')
    expect(updater.getUpdateStatus()).toEqual({
      state: 'error',
      failurePhase: 'download',
      version,
      message: 'Could not locate update bundle'
    })
    expectOneUpdaterContinuation()
  })

  it('stays held through a JS-only error until its fallback', async () => {
    await holdQuit()
    jsUpdater.emit('error', new Error('ZIP read failed'))
    expect(app.quit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(12_999)
    expect(app.quit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expectOneUpdaterContinuation()
  })

  it('survives a Restart that arrives while held, then resumes once on native failure', async () => {
    const updater = await holdQuit()
    updater.quitAndInstall('manual')
    jsUpdater.emit('error', new Error('ZIP read failed'))
    failNativeStaging('Could not locate update bundle')
    expect(isMacInstallRequested()).toBe(false)
    expectOneUpdaterContinuation()
    expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('falls back once after 15 s of native silence', async () => {
    await holdQuit()
    vi.advanceTimersByTime(12_999)
    expect(app.quit).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expectOneUpdaterContinuation()
  })
})

const lifecycleEvents = (event: string): unknown[] =>
  vi.mocked(recordUpdaterLifecycle).mock.calls.filter(([name]) => name === event)

async function settleInstallHandoff(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await vi.advanceTimersByTimeAsync(0)
  }
}

// A Restart upgrades a held Quit; once Squirrel has staged, any exit installs the bundle. An install that stops before
// commit therefore declines the Quit once and keeps Orca open, with the outcome on the update card.
describe.runIf(process.platform === 'darwin').each([
  {
    when: 'before the deadline',
    quitAt: 3 * 60_000,
    staging: { state: 'downloading', percent: 100 }
  },
  {
    when: 'across the deadline',
    quitAt: 899_000,
    staging: { state: 'error', messageCode: 'macStagingTimeout' }
  }
])('a held Quit upgraded by a Restart $when', ({ quitAt, staging }) => {
  async function holdQuitThenRestart({ automatic = false } = {}): Promise<UpdaterSetup> {
    const updater = await startStaging({ automatic })
    vi.advanceTimersByTime(quitAt)
    expect(requestQuit().preventDefault).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(1_000)
    updater.quitAndInstall('manual')
    expect(isMacInstallRequested()).toBe(true)
    vi.advanceTimersByTime(1_000)
    // Readiness arrives on the named side of the 15-minute guidance deadline.
    expect(updater.getUpdateStatus()).toMatchObject({ ...staging, version })
    return updater
  }

  function expectQuitDeclinedOnce(): void {
    expect(lifecycleEvents('macos_held_quit_declined')).toHaveLength(1)
    expect(isMacInstallRequested()).toBe(false)
    expect(app.quit).not.toHaveBeenCalled()
    // Past the held Quit's 15 s fallback: nothing exits or installs later on the declined Quit's behalf.
    vi.advanceTimersByTime(60_000)
    expect(app.quit).not.toHaveBeenCalled()
    expect(jsUpdater.quitAndInstall).not.toHaveBeenCalled()
    // A fresh Quit is the user's own and is not held again.
    expect(requestQuit().preventDefault).not.toHaveBeenCalled()
    expect(lifecycleEvents('macos_held_quit_declined')).toHaveLength(1)
  }

  it('stays open and shows the running-instance refusal', async () => {
    runningInstances = [4242]
    const updater = await holdQuitThenRestart()
    autoUpdater.emit('update-downloaded')
    await settleInstallHandoff()
    expect(lifecycleEvents('macos_install_blocked_by_running_instances')).toHaveLength(1)
    expect(updater.getUpdateStatus()).toMatchObject({
      state: 'error',
      version,
      retryAction: 'install',
      installBlock: { reason: 'running-instances', instances: [{ pid: 4242, kind: 'unknown' }] }
    })
    expectQuitDeclinedOnce()
  })

  describe.each([
    { mode: 'automatic updates on', automatic: true },
    { mode: 'manual updates', automatic: false }
  ])('when the handoff stops without publishing ($mode)', ({ automatic }) => {
    it('replaces the staging status with the ready update and starts no install', async () => {
      const updater = await holdQuitThenRestart({ automatic })
      vi.mocked(getLinuxPackageType).mockImplementationOnce(() => {
        throw new Error('handoff fault')
      })
      autoUpdater.emit('update-downloaded')
      await settleInstallHandoff()
      expect(lifecycleEvents('macos_deferred_install_handoff_failed')).toHaveLength(1)
      const ready = updater.getUpdateStatus()
      expect(ready).toMatchObject({ state: 'downloaded', version, heldQuitContinued: true })
      expect(ready).not.toHaveProperty('installing')
      expectQuitDeclinedOnce()
      expect(updater.getUpdateStatus()).toEqual(ready)
    })
  })

  it('hands the Quit to an install that proceeds', async () => {
    const updater = await holdQuitThenRestart()
    autoUpdater.emit('update-downloaded')
    await settleInstallHandoff()
    expect(jsUpdater.quitAndInstall).toHaveBeenCalledOnce()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloaded', installing: true })
    expect(lifecycleEvents('macos_held_quit_declined')).toHaveLength(0)
  })
})
