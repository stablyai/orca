import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChangelogData } from '#shared/updater/update-status-types'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'

const { downloadUpdateMock, fakeAutoUpdater } = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  const mock = vi.fn<(token?: { cancelled?: boolean }) => Promise<string[]>>()
  const emitter = new EventEmitter()
  return {
    downloadUpdateMock: mock,
    fakeAutoUpdater: Object.assign(emitter, {
      autoInstallOnAppQuit: false,
      downloadUpdate: mock
    })
  }
})

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: {
      isPackaged: true,
      getVersion: () => '1.5.0',
      on: vi.fn(),
      prependListener: vi.fn()
    },
    autoUpdater: new EventEmitter(),
    powerMonitor: { on: vi.fn() }
  }
})
vi.mock('../../bun-runtime/bun-aot-runtime-lifecycle', () => ({
  prestageBunAotRuntimeForUpdate: vi.fn(() => Promise.resolve())
}))
vi.mock('../linux-package/linux-update-package-type', () => ({
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../mac-install/updater-mac-install', () => ({
  beginMacUpdateDownload: vi.fn(),
  isMacInstallerReady: () => false,
  isMacInstallRequested: () => false,
  abandonDeferredMacInstall: vi.fn(),
  registerMacUpdaterEvents: vi.fn(),
  resetMacInstallState: vi.fn()
}))
vi.mock('./electron-updater-proxy-session', () => ({
  prepareElectronUpdaterProxySession: vi.fn()
}))
vi.mock('../electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => fakeAutoUpdater
}))

import { createUpdaterCollaborators } from '../updater-collaborators'
import { registerAutoUpdaterHandlers } from '../updater-events'
import { createUpdaterHandlerContext } from '../updater-handler-context'
import { AUTO_DOWNLOAD_STALL_TIMEOUT_MS, setUpdaterOutcomeSink } from './updater-state'

const SAMPLE_CHANGELOG: ChangelogData = {
  release: {
    title: 'Orca 1.6.0',
    description: 'Improvements',
    releaseNotesUrl: 'https://github.com/stablyai/orca/releases/tag/v1.6.0'
  },
  releasesBehind: 1
}

function makeDownloadsHarness(
  downloadUpdateImpl: (token?: { cancelled?: boolean }) => Promise<string[]>,
  options?: { withHandlers?: boolean }
) {
  fakeAutoUpdater.removeAllListeners()
  fakeAutoUpdater.autoInstallOnAppQuit = false
  downloadUpdateMock.mockReset().mockImplementation(downloadUpdateImpl)
  const updater = createUpdaterCollaborators()
  updater.settings.connect({ getAutomaticUpdateMode: () => 'auto' })
  updater.quitTimeInstall.setSupported(true)
  if (options?.withHandlers) {
    const autoUpdater = updater.feed.autoUpdater()
    registerAutoUpdaterHandlers(createUpdaterHandlerContext(autoUpdater, updater))
  }
  const installRequestSpy = vi.spyOn(updater.installs, 'request')
  const sendErrorSpy = vi.spyOn(updater.status, 'sendError')
  return { updater, installRequestSpy, sendErrorSpy }
}

afterEach(() => {
  fakeAutoUpdater.removeAllListeners()
  setUpdaterOutcomeSink(null)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('UpdateDownloads background download lifecycle', () => {
  it('keeps interactive background downloads in downloaded state without calling installs.request(automatic)', async () => {
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    const { updater, installRequestSpy } = makeDownloadsHarness(() => Promise.resolve([]))

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )
    await Promise.resolve()

    updater.downloads.publishProgress({ state: 'downloaded', version: '1.6.0' })

    expect(installRequestSpy).not.toHaveBeenCalled()
    expect(updater.status.current).toEqual({
      state: 'downloaded',
      version: '1.6.0',
      automaticDownload: true
    })
    expect(outcomes).toContainEqual({
      stage: 'download',
      trigger: 'background',
      result: 'succeeded',
      reason: 'none'
    })
    updater.downloads.dispose()
  })

  it('caps automatic download failures at 2 for the active version and resets when version changes or succeeds', async () => {
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    let shouldFail = true
    const { updater, sendErrorSpy } = makeDownloadsHarness(() =>
      shouldFail ? Promise.reject(new Error('network reset')) : Promise.resolve([])
    )

    updater.available.offer('1.6.0')
    for (let attempt = 0; attempt < 3; attempt += 1) {
      updater.downloads.publishOffer(
        { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
        { eligible: true, backgroundCheck: true }
      )
      await Promise.resolve()
      await Promise.resolve()
    }

    expect(downloadUpdateMock).toHaveBeenCalledTimes(2)
    expect(sendErrorSpy).not.toHaveBeenCalled()
    expect(updater.status.current).toEqual({
      state: 'available',
      version: '1.6.0',
      changelog: SAMPLE_CHANGELOG
    })
    expect(
      outcomes.filter((o) => o.result === 'failed' && o.reason === 'download_error')
    ).toHaveLength(2)

    // Advancing to a new version replaces the single active-offer retry record.
    updater.available.offer('1.7.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.7.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(downloadUpdateMock).toHaveBeenCalledTimes(3)

    // Returning to an earlier version after advancing has no stale retained failure entry.
    shouldFail = false
    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )
    await Promise.resolve()
    expect(downloadUpdateMock).toHaveBeenCalledTimes(4)
    updater.downloads.publishProgress({ state: 'downloaded', version: '1.6.0' })
    expect(updater.status.current.state).toBe('downloaded')
    updater.downloads.dispose()
  })

  it('requires strictly increasing transferred bytes to reset the stall timer and isolates late progress', () => {
    vi.useFakeTimers()
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    let observedToken: { cancelled?: boolean } | undefined
    const { updater } = makeDownloadsHarness(
      (token) => {
        observedToken = token
        return new Promise(() => {})
      },
      { withHandlers: true }
    )

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )

    // Strict increase in transferred bytes at 4 min resets the 5-min stall clock.
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS - 60_000)
    fakeAutoUpdater.emit('download-progress', { delta: 1024, transferred: 1024, percent: 25 })
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS - 60_000)
    expect(updater.status.current.state).toBe('downloading')

    // Repeated identical transferred byte count must NOT reset the stall timer.
    fakeAutoUpdater.emit('download-progress', { delta: 0, transferred: 1024, percent: 25 })
    vi.advanceTimersByTime(60_000)
    expect(observedToken?.cancelled).toBe(true)
    expect(updater.status.current).toEqual({
      state: 'available',
      version: '1.6.0',
      changelog: SAMPLE_CHANGELOG
    })
    expect(outcomes).toContainEqual({
      stage: 'download',
      trigger: 'background',
      result: 'failed',
      reason: 'download_stalled'
    })

    // Late progress after timeout must not move 'available' back to 'downloading'.
    fakeAutoUpdater.emit('download-progress', { delta: 512, transferred: 1536, percent: 40 })
    expect(updater.status.current.state).toBe('available')
    updater.downloads.dispose()
  })

  it('guards manual Retry with a stall watchdog while a prior stalled transfer is still settling', async () => {
    vi.useFakeTimers()
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    let rejectFirst!: (err: Error) => void
    let callCount = 0
    const { updater } = makeDownloadsHarness(
      () => {
        callCount += 1
        if (callCount === 1) {
          return new Promise<string[]>((_resolve, reject) => {
            rejectFirst = reject
          })
        }
        return new Promise<string[]>(() => {})
      },
      { withHandlers: true }
    )

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )

    // First automatic attempt stalls while its underlying promise stays pending.
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    expect(updater.status.current.state).toBe('available')

    // Manual retry waits for the prior transfer to settle and isolates its late events.
    updater.downloads.download(false)
    expect(updater.status.current.state).toBe('downloading')
    expect(downloadUpdateMock).toHaveBeenCalledTimes(1)
    fakeAutoUpdater.emit('download-progress', { delta: 512, transferred: 512, percent: 50 })
    expect(updater.status.current).toMatchObject({ state: 'downloading', percent: 0 })

    // Once the cancelled first transfer settles, manual retry launches a fresh transfer with a watchdog.
    rejectFirst(new Error('cancelled'))
    await Promise.resolve()
    await Promise.resolve()
    expect(downloadUpdateMock).toHaveBeenCalledTimes(2)

    // If the fresh manual retry also stalls, its watchdog settles it cleanly instead of hanging forever.
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    expect(updater.status.current.state).toBe('error')
    expect(outcomes).toContainEqual({
      stage: 'download',
      trigger: 'manual',
      result: 'failed',
      reason: 'download_stalled'
    })
    updater.downloads.dispose()
  })

  it('retains zero waiters across 10 expired retries when a cancelled native promise stays pending', async () => {
    vi.useFakeTimers()
    let rejectFirst!: (err: Error) => void
    let thenAttachments = () => 0
    let catchAttachments = () => 0
    let callCount = 0
    const { updater } = makeDownloadsHarness(
      () => {
        callCount += 1
        if (callCount === 1) {
          const pending = new Promise<string[]>((_resolve, reject) => {
            rejectFirst = reject
          })
          const thenSpy = vi.spyOn(pending, 'then')
          const catchSpy = vi.spyOn(pending, 'catch')
          thenAttachments = () => thenSpy.mock.calls.length
          catchAttachments = () => catchSpy.mock.calls.length
          return pending
        }
        return Promise.resolve([])
      },
      { withHandlers: true }
    )

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )
    expect(thenAttachments()).toBe(1)
    expect(catchAttachments()).toBe(0)

    // Initial automatic attempt stalls while its native promise never settles.
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    expect(updater.status.current.state).toBe('available')

    // Repeat 10 manual retries that each expire; zero extra handlers attach to the stuck promise.
    for (let i = 0; i < 10; i += 1) {
      updater.downloads.download(false)
      expect(updater.status.current.state).toBe('downloading')
      vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
      expect(updater.status.current.state).toBe('error')
      expect(vi.getTimerCount()).toBe(0)
    }

    expect(downloadUpdateMock).toHaveBeenCalledTimes(1)
    expect(thenAttachments()).toBe(1)
    expect(catchAttachments()).toBe(0)

    // Late rejection of the stuck transfer must not auto-fire an expired retry, and a new Retry works.
    rejectFirst(new Error('late cancel'))
    await Promise.resolve()
    await Promise.resolve()
    expect(downloadUpdateMock).toHaveBeenCalledTimes(1)

    updater.downloads.download(false)
    expect(downloadUpdateMock).toHaveBeenCalledTimes(2)
    updater.downloads.dispose()
  })

  it('arms the stall watchdog on a fresh manual Retry even when the cancelled automatic promise settled before clicking Retry', async () => {
    vi.useFakeTimers()
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    const tokens: ({ cancelled?: boolean } | undefined)[] = []
    let rejectFirst!: (err: Error) => void
    const { updater } = makeDownloadsHarness(
      (token) => {
        tokens.push(token)
        if (tokens.length === 1) {
          return new Promise<string[]>((_resolve, reject) => {
            rejectFirst = reject
          })
        }
        return new Promise<string[]>(() => {})
      },
      { withHandlers: true }
    )

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )

    // Automatic download stalls and its cancelled promise settles BEFORE user clicks Retry.
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    expect(tokens[0]?.cancelled).toBe(true)
    expect(updater.status.current.state).toBe('available')

    rejectFirst(new Error('cancelled'))
    await Promise.resolve()
    await Promise.resolve()

    // Fresh manual retry starts immediately and still gets a 5-minute stall watchdog.
    updater.downloads.download(false)
    expect(downloadUpdateMock).toHaveBeenCalledTimes(2)
    expect(updater.status.current).toMatchObject({ state: 'downloading', percent: 0 })
    expect(vi.getTimerCount()).toBe(1)

    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS)
    expect(tokens[1]?.cancelled).toBe(true)
    expect(updater.status.current.state).toBe('error')
    expect(vi.getTimerCount()).toBe(0)
    expect(outcomes).toContainEqual({
      stage: 'download',
      trigger: 'manual',
      result: 'failed',
      reason: 'download_stalled'
    })
    updater.downloads.dispose()
  })

  it('invalidates active download timers and prevents stale restores after team policy withdrawal', async () => {
    vi.useFakeTimers()
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    let rejectDownload!: (err: Error) => void
    let disableUpdates = false
    const { updater } = makeDownloadsHarness(
      () =>
        new Promise<string[]>((_resolve, reject) => {
          rejectDownload = reject
        }),
      { withHandlers: true }
    )
    updater.settings.connect({
      getAutomaticUpdateMode: () => 'auto',
      getTeamUpdatePolicy: () =>
        disableUpdates ? { disableUpdates: true, orgIds: ['org-1'] } : undefined
    })

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )
    expect(updater.status.current.state).toBe('downloading')

    // Policy disables updates while the automatic download is in flight.
    disableUpdates = true
    updater.monitors.applyTeamPolicyChange({ disableUpdates: true, orgIds: ['org-1'] })
    expect(updater.status.current).toMatchObject({
      state: 'error',
      messageCode: 'teamUpdatePolicy'
    })

    // Advancing past the stall window, rejecting the old promise, and emitting late progress must not restore 'available'.
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS + 1000)
    rejectDownload(new Error('aborted'))
    await Promise.resolve()
    await Promise.resolve()
    fakeAutoUpdater.emit('download-progress', { delta: 512, transferred: 512, percent: 50 })

    expect(updater.status.current).toMatchObject({
      state: 'error',
      messageCode: 'teamUpdatePolicy'
    })
    expect(outcomes).toHaveLength(0)

    // Re-enabling policy lets a subsequent allowed offer download normally.
    disableUpdates = false
    downloadUpdateMock.mockResolvedValueOnce([])
    updater.available.offer('1.7.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.7.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )
    expect(updater.status.current).toMatchObject({ state: 'downloading', version: '1.7.0' })
    updater.downloads.dispose()
  })

  it('settles macOS late event-only Squirrel errors after downloadUpdate resolves without sticking at 100%', async () => {
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    const { updater, sendErrorSpy } = makeDownloadsHarness(() => Promise.resolve([]), {
      withHandlers: true
    })

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )
    // MacUpdater resolves downloadUpdate on HTTP finish while Squirrel is still validating the ZIP.
    await Promise.resolve()
    updater.macStaging.start('1.6.0')
    updater.downloads.publishProgress({ state: 'downloading', percent: 100, version: '1.6.0' })
    expect(updater.status.current).toMatchObject({
      state: 'downloading',
      percent: 100,
      version: '1.6.0'
    })

    // Squirrel fails validation asynchronously and MacUpdater re-emits 'error' without rejecting any promise.
    updater.macStaging.finish()
    fakeAutoUpdater.emit('error', new Error('Code signature validation failed'))

    expect(sendErrorSpy).not.toHaveBeenCalled()
    expect(updater.status.current).toEqual({
      state: 'available',
      version: '1.6.0',
      changelog: SAMPLE_CHANGELOG
    })
    expect(outcomes).toEqual([
      {
        stage: 'download',
        trigger: 'background',
        result: 'failed',
        reason: 'download_error'
      }
    ])
    updater.downloads.dispose()
  })

  it('clears the active download and stall watchdog when a Linux .deb/.rpm manual-install status finishes', async () => {
    vi.useFakeTimers()
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    let observedToken: { cancelled?: boolean } | undefined
    const { updater, sendErrorSpy } = makeDownloadsHarness(
      (token) => {
        observedToken = token
        return Promise.resolve([])
      },
      { withHandlers: true }
    )

    updater.available.offer('1.6.0')
    updater.status.send({ state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG })
    updater.downloads.download(false)
    await Promise.resolve()
    expect(updater.downloads.hasActiveDownloadAttempt()).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    const manualInstallStatus = {
      state: 'error' as const,
      message: 'Install the downloaded package manually.',
      messageCode: 'linuxPackageManualInstall',
      recovery: {
        kind: 'linux-package-install' as const,
        packageType: 'deb' as const,
        reason: 'manual-install-required' as const,
        version: '1.6.0'
      }
    }
    let activeDuringSend: boolean | undefined
    const sendSpy = vi.spyOn(updater.status, 'send').mockImplementationOnce((next, opts) => {
      activeDuringSend = updater.downloads.hasActiveDownloadAttempt()
      return Object.getPrototypeOf(updater.status).send.call(updater.status, next, opts)
    })

    updater.downloads.publishProgress(manualInstallStatus)

    expect(sendSpy).toHaveBeenCalledWith(manualInstallStatus)
    expect(activeDuringSend).toBe(false)
    expect(updater.downloads.hasActiveDownloadAttempt()).toBe(false)
    expect(observedToken?.cancelled).not.toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(updater.status.current).toEqual(manualInstallStatus)

    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS + 60_000)

    expect(updater.status.current).toEqual(manualInstallStatus)
    expect(sendErrorSpy).not.toHaveBeenCalled()
    expect(outcomes).toHaveLength(0)
    updater.downloads.dispose()
  })
})
