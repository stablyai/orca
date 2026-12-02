import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import type { BrowserWindow } from 'electron'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { UpdaterSetup, type UpdaterSetupOptions } from './updater-setup'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  PENDING_OFFER_PROBE_INTERVAL_MS,
  PENDING_OFFER_PROBE_RETRY_MS
} from './updater-state'
import { fetchNewerReleaseTagsWithReadiness } from '../releases/updater-prerelease-feed'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    app: Object.assign(new EventEmitter(), { isPackaged: true, getVersion: () => '1.4.285' }),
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
vi.mock('../electron-updater-loader', () => ({ loadElectronAutoUpdater: () => jsUpdater }))
vi.mock('../releases/updater-prerelease-feed', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchNewerReleaseTagsWithReadiness: vi.fn()
}))
// Keep Linux CI hosts on the self-updating path regardless of their package markers.
vi.mock('../linux-package/linux-update-package-type', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../nudges/nudge-campaign', () => ({
  fetchNudge: async () => null,
  shouldApplyNudge: () => false
}))

const feed = vi.mocked(fetchNewerReleaseTagsWithReadiness)
// The version electron-updater's manifest reports for the currently pinned feed.
let manifestVersion = '1.4.286'
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn(),
  checkForUpdates: vi.fn(async () => {
    jsUpdater.emit('checking-for-update')
    jsUpdater.emit('update-available', { version: manifestVersion })
  }),
  downloadUpdate: vi.fn(async () => [])
})

type ProbeInternals = {
  sendStatus(status: UpdateStatus): void
  ignoreUpdateDelayOnce: boolean
  delayedUpdate: unknown
  includePrereleaseActive: boolean
  isPinnedBuildActive: boolean
  activeUpdateSource: string
  pendingOfferProbeTimer: unknown
  nextPendingOfferProbeAt: number | null
}

function internals(updater: UpdaterSetup): ProbeInternals {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests drive protected updater state directly
  return updater as unknown as ProbeInternals
}

function feedHasNewest(version: string): void {
  feed.mockResolvedValue({ state: 'ready', tags: [`v${version}`] })
}

let sentStatuses: UpdateStatus[] = []
let lastUpdateCheckAt: number | null = null

function createUpdater(opts: UpdaterSetupOptions = {}): UpdaterSetup {
  const window = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, status: UpdateStatus) => {
        if (channel === 'updater:status') {
          sentStatuses.push(status)
        }
      }
    }
  }
  const updater = new UpdaterSetup()
  updater.setupAutoUpdater(null, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the updater only sends status through webContents
    getMainWindow: () => window as unknown as BrowserWindow,
    getLastUpdateCheckAt: () => lastUpdateCheckAt,
    setLastUpdateCheckAt: (timestamp) => {
      lastUpdateCheckAt = timestamp
    },
    ...opts
  })
  return updater
}

/** Publishes an unacted 286 offer from a routine background check. */
async function offer286(updater: UpdaterSetup): Promise<void> {
  feedHasNewest('1.4.286')
  manifestVersion = '1.4.286'
  updater.checkForUpdates()
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  feed.mockClear()
  jsUpdater.checkForUpdates.mockClear()
  jsUpdater.setFeedURL.mockClear()
  sentStatuses = []
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  lastUpdateCheckAt = Date.now()
  sentStatuses = []
  feed.mockReset()
  jsUpdater.checkForUpdates.mockClear()
  jsUpdater.setFeedURL.mockClear()
  jsUpdater.downloadUpdate.mockClear()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  autoUpdater.removeAllListeners()
  app.removeAllListeners()
  powerMonitor.removeAllListeners()
  jsUpdater.removeAllListeners()
  beginMacUpdateDownload()
})

describe('pending release offer probe', () => {
  it('replaces a superseded offer so Update downloads the newest release', async () => {
    const updater = createUpdater()
    await offer286(updater)

    feedHasNewest('1.4.287')
    manifestVersion = '1.4.287'
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(feed).toHaveBeenCalled()
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(jsUpdater.setFeedURL.mock.calls.at(-1)?.[0]).toMatchObject({
      url: expect.stringContaining('v1.4.287')
    })
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })

    updater.downloadUpdate()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.287' })
  })

  it('leaves the offer, its status and the daily check alone when nothing newer is ready', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const statusBefore = updater.getUpdateStatus()

    feedHasNewest('1.4.286')
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(feed).toHaveBeenCalledTimes(1)
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(sentStatuses).toEqual([])
    expect(updater.getUpdateStatus()).toBe(statusBefore)

    // The next probe waits a full interval; the daily check still runs on its own timer.
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS - 1)
    expect(feed).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(feed).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS)
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it('keeps the card when the probe fails and retries with a bounded backoff', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const statusBefore = updater.getUpdateStatus()

    feed.mockRejectedValue(new Error('getaddrinfo ENOTFOUND github.com'))
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(feed).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toBe(statusBefore)
    expect(sentStatuses).toEqual([])

    // Repeated focus inside the cooldown does not hammer the feed.
    app.emit('browser-window-focus')
    app.emit('browser-window-focus')
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_RETRY_MS - 1)
    expect(feed).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(feed).toHaveBeenCalledTimes(2)

    // An unavailable feed counts as a failure too, and the backoff doubles.
    feed.mockResolvedValue({ state: 'unavailable', tags: [], unavailableReason: 'feed' })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_RETRY_MS * 2)
    expect(feed).toHaveBeenCalledTimes(3)
    expect(updater.getUpdateStatus()).toBe(statusBefore)

    // Back online: the next retry refreshes the offer.
    feedHasNewest('1.4.287')
    manifestVersion = '1.4.287'
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_RETRY_MS * 4)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })
  })

  it('caps the failure backoff at the probe interval', async () => {
    const updater = createUpdater()
    await offer286(updater)
    feed.mockRejectedValue(new Error('offline'))
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    for (let failures = 1; failures < 8; failures += 1) {
      await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    }
    const calls = feed.mock.calls.length
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(feed.mock.calls.length).toBe(calls + 1)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  })

  it('respects the update delay and channel without touching delay state', async () => {
    const updater = createUpdater({ getUpdateDelayDays: () => 3 })
    feed.mockResolvedValue({
      state: 'ready',
      tags: ['v1.4.286'],
      releaseDelay: { heldRelease: null, isTagOldEnough: () => true }
    })
    manifestVersion = '1.4.286'
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })

    const state = internals(updater)
    const delayedUpdateSentinel = { version: '1.4.288' }
    state.delayedUpdate = delayedUpdateSentinel
    state.ignoreUpdateDelayOnce = true
    state.includePrereleaseActive = true
    feed.mockClear()
    jsUpdater.setFeedURL.mockClear()

    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(feed).toHaveBeenCalledTimes(1)
    expect(feed.mock.calls[0]?.[0]).toBe('1.4.285')
    expect(feed.mock.calls[0]?.[2]).toMatchObject({
      includePrerelease: true,
      minReleaseAgeMs: 3 * 24 * 60 * 60 * 1000
    })
    expect(state.delayedUpdate).toBe(delayedUpdateSentinel)
    expect(state.ignoreUpdateDelayOnce).toBe(true)
    expect(jsUpdater.setFeedURL).not.toHaveBeenCalled()
  })

  it('treats an unknown release age under a delay as a failed probe', async () => {
    const updater = createUpdater({ getUpdateDelayDays: () => 3 })
    feed.mockResolvedValue({
      state: 'ready',
      tags: ['v1.4.286'],
      releaseDelay: { heldRelease: null, isTagOldEnough: () => true }
    })
    manifestVersion = '1.4.286'
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)
    feed.mockClear()

    // Without release ages the delay cannot be proven, so the newer tag must not be offered.
    feedHasNewest('1.4.287')
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(feed).toHaveBeenCalledTimes(1)
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
    expect(internals(updater).nextPendingOfferProbeAt).toBe(
      Date.now() + PENDING_OFFER_PROBE_RETRY_MS
    )
  })

  it.each<[string, (state: ProbeInternals) => void]>([
    ['downloaded', (state) => state.sendStatus({ state: 'downloaded', version: '1.4.286' })],
    [
      'downloading',
      (state) => state.sendStatus({ state: 'downloading', percent: 10, version: '1.4.286' })
    ],
    [
      'automatic download',
      (state) =>
        state.sendStatus({
          state: 'available',
          version: '1.4.290',
          changelog: null,
          automaticDownload: true
        })
    ],
    [
      'externally managed',
      (state) =>
        state.sendStatus({
          state: 'available',
          version: '1.4.290',
          changelog: null,
          externallyManaged: true
        })
    ],
    [
      'pinned build',
      (state) => {
        state.isPinnedBuildActive = true
        state.sendStatus({ state: 'available', version: '1.4.290', changelog: null })
      }
    ],
    [
      'local build',
      (state) => {
        state.activeUpdateSource = 'local'
        state.sendStatus({ state: 'available', version: '1.4.290', changelog: null })
      }
    ]
  ])('never probes a %s status', async (_label, enter) => {
    const updater = createUpdater()
    await offer286(updater)
    enter(internals(updater))
    expect(internals(updater).pendingOfferProbeTimer).toBeNull()

    feedHasNewest('1.4.287')
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS * 3)
    app.emit('browser-window-focus')
    await vi.advanceTimersByTimeAsync(0)
    expect(feed).not.toHaveBeenCalled()
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('probes an overdue offer on focus or wake, but not before it is due', async () => {
    const updater = createUpdater()
    await offer286(updater)
    feedHasNewest('1.4.286')

    // Timers lag across sleep: move the clock without firing them.
    vi.setSystemTime(Date.now() + PENDING_OFFER_PROBE_INTERVAL_MS - 60_000)
    app.emit('browser-window-focus')
    await vi.advanceTimersByTimeAsync(0)
    expect(feed).not.toHaveBeenCalled()

    vi.setSystemTime(Date.now() + 60_000)
    powerMonitor.emit('resume')
    await vi.advanceTimersByTimeAsync(0)
    expect(feed).toHaveBeenCalledTimes(1)
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('keeps the daily focus threshold when no offer is pending', async () => {
    const updater = createUpdater()
    feed.mockResolvedValue({ state: 'no-newer', tags: [] })
    internals(updater).sendStatus({ state: 'not-available' })

    vi.setSystemTime(Date.now() + PENDING_OFFER_PROBE_INTERVAL_MS * 5)
    app.emit('browser-window-focus')
    await vi.advanceTimersByTimeAsync(0)
    expect(feed).not.toHaveBeenCalled()
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('drops a probe result once the user acts on the offer', async () => {
    const updater = createUpdater()
    await offer286(updater)
    let resolveProbe: ((value: Awaited<ReturnType<typeof feed>>) => void) | undefined
    feed.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveProbe = resolve
        })
    )
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(feed).toHaveBeenCalledTimes(1)

    updater.downloadUpdate()
    resolveProbe?.({ state: 'ready', tags: ['v1.4.287'] })
    await vi.advanceTimersByTimeAsync(0)

    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.286' })
  })

  it('clears the probe timer when the offer is acted on or checks are turned off', async () => {
    let mode: 'notify' | 'off' = 'notify'
    const updater = createUpdater({ getAutomaticUpdateMode: () => mode })
    await offer286(updater)
    expect(internals(updater).pendingOfferProbeTimer).not.toBeNull()

    mode = 'off'
    updater.applyAutomaticUpdatesSetting()
    expect(internals(updater).pendingOfferProbeTimer).toBeNull()
    feedHasNewest('1.4.287')
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS * 2)
    expect(feed).not.toHaveBeenCalled()

    // Turning checks back on resumes probing the offer still on screen.
    mode = 'notify'
    updater.applyAutomaticUpdatesSetting()
    expect(internals(updater).pendingOfferProbeTimer).not.toBeNull()

    updater.downloadUpdate()
    expect(internals(updater).pendingOfferProbeTimer).toBeNull()
    expect(internals(updater).nextPendingOfferProbeAt).toBeNull()
  })
})
