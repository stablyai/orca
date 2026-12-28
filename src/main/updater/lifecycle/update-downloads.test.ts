import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ChangelogData } from '#shared/updater/update-status-types'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'

const { downloadUpdateMock } = vi.hoisted(() => ({
  downloadUpdateMock: vi.fn<(token?: { cancelled?: boolean }) => Promise<string[]>>()
}))

vi.mock('electron', () => ({
  app: { isPackaged: true, getVersion: () => '1.5.0' }
}))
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
  abandonDeferredMacInstall: vi.fn()
}))
vi.mock('./electron-updater-proxy-session', () => ({
  prepareElectronUpdaterProxySession: vi.fn()
}))
vi.mock('../electron-updater-loader', () => ({
  loadElectronAutoUpdater: () => ({
    autoInstallOnAppQuit: false,
    downloadUpdate: downloadUpdateMock
  })
}))

import { createUpdaterCollaborators } from '../updater-collaborators'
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
  downloadUpdateImpl: (token?: { cancelled?: boolean }) => Promise<string[]>
) {
  downloadUpdateMock.mockReset().mockImplementation(downloadUpdateImpl)
  const updater = createUpdaterCollaborators()
  updater.settings.connect({ getAutomaticUpdateMode: () => 'auto' })
  updater.quitTimeInstall.setSupported(true)
  const installRequestSpy = vi.spyOn(updater.installs, 'request')
  const sendErrorSpy = vi.spyOn(updater.status, 'sendError')
  return { updater, installRequestSpy, sendErrorSpy }
}

afterEach(() => {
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

  it('caps automatic background download failures at 2 per version and falls back to available', async () => {
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    const { updater, sendErrorSpy } = makeDownloadsHarness(() =>
      Promise.reject(new Error('network reset'))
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
    updater.downloads.dispose()
  })

  it('times out a stalled background download after 5 minutes of inactivity and resets on progress', () => {
    vi.useFakeTimers()
    const outcomes: AppUpdateOutcome[] = []
    setUpdaterOutcomeSink((o) => outcomes.push(o))
    let observedToken: { cancelled?: boolean } | undefined
    const { updater } = makeDownloadsHarness((token) => {
      observedToken = token
      return new Promise(() => {})
    })

    updater.available.offer('1.6.0')
    updater.downloads.publishOffer(
      { state: 'available', version: '1.6.0', changelog: SAMPLE_CHANGELOG },
      { eligible: true, backgroundCheck: true }
    )

    // Progress at 4 min resets the 5-min stall clock.
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS - 60_000)
    updater.downloads.publishProgress({ state: 'downloading', percent: 25, version: '1.6.0' })
    vi.advanceTimersByTime(AUTO_DOWNLOAD_STALL_TIMEOUT_MS - 60_000)
    expect(updater.status.current.state).toBe('downloading')

    // 5 full minutes with no progress triggers stall timeout and fallback to available.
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
    updater.downloads.dispose()
  })
})
