import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import type { BrowserWindow } from 'electron'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { UpdaterSetup, type UpdaterSetupOptions } from './updater-setup'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  PENDING_OFFER_PROBE_INTERVAL_MS,
  PENDING_OFFER_PROBE_RETRY_MS,
  PENDING_OFFER_REFRESH_TIMEOUT_MS
} from './updater-state'
import { compareVersions } from '../releases/updater-fallback'
import {
  fetchNewerReleaseTagsWithReadiness,
  type FetchNewerReleaseTagsResult
} from '../releases/updater-prerelease-feed'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'

const APP_VERSION = '1.4.285'

const packaging = vi.hoisted(() => ({ packaged: true }))
const nudgeCampaign = vi.hoisted((): { nudge: { id: string } | null } => ({ nudge: null }))

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events')
  const app = Object.defineProperty(new EventEmitter(), 'isPackaged', {
    get: () => packaging.packaged
  })
  return {
    app: Object.assign(app, { getVersion: () => '1.4.285' }),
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
vi.mock('../releases/updater-pinned-remote-target', () => ({
  resolveHostPinnedRemoteTarget: async ({ rawTag }: { rawTag: string }) => ({
    kind: 'ready',
    tag: rawTag,
    includePrerelease: false,
    delayedUpdate: null
  })
}))
// Every host behaves like a self-updating install, whatever its package markers say.
vi.mock('../linux-package/linux-update-package-type', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLinuxPackageType: () => 'non-root',
  isExternallyManagedLinuxInstall: () => false
}))
vi.mock('../releases/updater-changelog', () => ({ fetchChangelog: async () => null }))
vi.mock('../nudges/nudge-campaign', () => ({
  fetchNudge: async () => nudgeCampaign.nudge,
  shouldApplyNudge: () => nudgeCampaign.nudge !== null
}))

/** Subclass seam: exposes the protected state these tests drive, without casts. */
class TestUpdater extends UpdaterSetup {
  publish(status: UpdateStatus): void {
    this.sendStatus(status)
  }
  isProbeArmed(): boolean {
    return this.pendingOfferProbeTimer !== null
  }
  nextProbeAt(): number | null {
    return this.nextPendingOfferProbeAt
  }
  delayState(): { delayedUpdate: unknown; ignoreUpdateDelayOnce: boolean } {
    return { delayedUpdate: this.delayedUpdate, ignoreUpdateDelayOnce: this.ignoreUpdateDelayOnce }
  }
  holdDelayState(version: string): void {
    this.delayedUpdate = {
      version,
      releasedAt: '2026-12-01T00:00:00Z',
      availableAt: '2026-12-04T00:00:00Z',
      delayDays: 3
    }
    this.ignoreUpdateDelayOnce = true
  }
  includePrereleases(): void {
    this.includePrereleaseActive = true
  }
  enterPinnedBuild(): void {
    this.isPinnedBuildActive = true
  }
  enterLocalBuild(): void {
    this.activeUpdateSource = 'local'
  }
  checkNudgeNow(): Promise<void> {
    this.lastNudgeCheckAt = Number.NEGATIVE_INFINITY
    return this.checkForUpdateNudge()
  }
}

// ---- Release feed double (what the probe and the routine preflight read) ----
const feed = vi.mocked(fetchNewerReleaseTagsWithReadiness)
const releaseFeed: {
  releases: string[]
  failure: Error | null
  override: FetchNewerReleaseTagsResult | null
} = { releases: ['1.4.286'], failure: null, override: null }

// ---- Native updater double: its download target is whatever the pinned feed's check cached ----
type NativeTag = { version?: string; notAvailable?: boolean; fail?: string; gate?: Promise<void> }
const nativeTags = new Map<string, NativeTag>()
const native: {
  feedUrl: string
  cached: { version: string; feedUrl: string } | null
  downloads: string[]
  /** setFeedURL throws for this tag, as when the feed cannot be re-pinned. */
  rejectFeedTag: string | null
} = { feedUrl: '', cached: null, downloads: [], rejectFeedTag: null }
const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn((options: { url: string }) => {
    if (native.rejectFeedTag && options.url.endsWith(`/${native.rejectFeedTag}`)) {
      throw new Error(`cannot pin ${native.rejectFeedTag}`)
    }
    native.feedUrl = options.url
  }),
  checkForUpdates: vi.fn(async () => {
    jsUpdater.emit('checking-for-update')
    const tag = native.feedUrl.slice(native.feedUrl.lastIndexOf('/') + 1)
    const behavior = nativeTags.get(tag) ?? {}
    await behavior.gate
    if (behavior.fail) {
      const error = new Error(behavior.fail)
      jsUpdater.emit('error', error)
      throw error
    }
    const updateInfo = { version: behavior.version ?? tag.replace(/^v/, '') }
    if (behavior.notAvailable || compareVersions(updateInfo.version, APP_VERSION) <= 0) {
      // Model the worst case: a no-update answer leaves nothing downloadable cached.
      native.cached = null
      jsUpdater.emit('update-not-available', updateInfo)
      return { isUpdateAvailable: false, updateInfo }
    }
    native.cached = { version: updateInfo.version, feedUrl: native.feedUrl }
    jsUpdater.emit('update-available', updateInfo)
    return { isUpdateAvailable: true, updateInfo }
  }),
  downloadUpdate: vi.fn(async () => {
    native.downloads.push(native.cached?.version ?? 'none')
    return []
  })
})

let sentStatuses: UpdateStatus[] = []
let sentChannels: string[] = []
let lastUpdateCheckAt: number | null = null

function createUpdater(opts: UpdaterSetupOptions = {}): TestUpdater {
  const window = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, status: UpdateStatus) => {
        sentChannels.push(channel)
        if (channel === 'updater:status') {
          sentStatuses.push(status)
        }
      }
    }
  }
  const updater = new TestUpdater()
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
async function offer286(updater: TestUpdater): Promise<void> {
  releaseFeed.releases = ['1.4.286']
  updater.checkForUpdates()
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  expect(native.cached?.version).toBe('1.4.286')
  feed.mockClear()
  jsUpdater.checkForUpdates.mockClear()
  jsUpdater.setFeedURL.mockClear()
  sentStatuses = []
}

function ship287(): void {
  releaseFeed.releases = ['1.4.287', '1.4.286']
}

function feedUrlTag(): string {
  return native.feedUrl.slice(native.feedUrl.lastIndexOf('/') + 1)
}

/** Ships 287 and holds the refresh's native check of it until the returned opener runs. */
function gate287(behavior: NativeTag = {}): () => void {
  let open: (() => void) | undefined
  nativeTags.set('v1.4.287', { ...behavior, gate: new Promise((resolve) => (open = resolve)) })
  ship287()
  return () => open?.()
}

function thrownMessage(call: () => unknown): string {
  try {
    call()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return 'no error'
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  lastUpdateCheckAt = Date.now()
  sentStatuses = []
  sentChannels = []
  nudgeCampaign.nudge = null
  releaseFeed.releases = ['1.4.286']
  releaseFeed.failure = null
  releaseFeed.override = null
  nativeTags.clear()
  native.feedUrl = ''
  native.cached = null
  native.downloads = []
  native.rejectFeedTag = null
  packaging.packaged = true
  feed.mockReset()
  feed.mockImplementation(async (current, maxTags, options = {}) => {
    if (releaseFeed.failure) {
      throw releaseFeed.failure
    }
    const releaseDelay = options.minReleaseAgeMs
      ? { releaseDelay: { heldRelease: null, isTagOldEnough: () => true } }
      : {}
    if (releaseFeed.override) {
      return { ...releaseDelay, ...releaseFeed.override }
    }
    const floor = options.minExclusiveVersion
    const tags = releaseFeed.releases
      .filter((version) => compareVersions(version, current) > 0)
      .filter((version) => !floor || compareVersions(version, floor) > 0)
      .slice(0, maxTags)
      .map((version) => `v${version}`)
    return tags.length
      ? { state: 'ready', tags, ...releaseDelay }
      : { state: 'no-newer', tags: [], ...releaseDelay }
  })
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

describe('pending release offer refresh', () => {
  it('replaces a superseded offer silently, so Update downloads the newest release', async () => {
    const updater = createUpdater()
    await offer286(updater)

    ship287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(feed.mock.calls[0]?.[2]).toMatchObject({ minExclusiveVersion: '1.4.286' })
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(feedUrlTag()).toBe('v1.4.287')
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })
    // The card never unmounts: no checking or not-available status is broadcast.
    expect(sentStatuses.map((status) => status.state)).toEqual(['available'])

    updater.downloadUpdate()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.287' })
    expect(native.downloads).toEqual(['1.4.287'])
  })

  it('leaves the offer, its status and the daily check alone when nothing newer is ready', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const statusBefore = updater.getUpdateStatus()

    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(feed).toHaveBeenCalledTimes(1)
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(sentStatuses).toEqual([])
    expect(updater.getUpdateStatus()).toBe(statusBefore)

    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS - 1)
    expect(feed).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(feed).toHaveBeenCalledTimes(2)
    // The daily check still runs on its own timer.
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_CHECK_INTERVAL_MS)
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it('keeps the card when the probe fails and retries with a bounded backoff', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const statusBefore = updater.getUpdateStatus()

    releaseFeed.failure = new Error('getaddrinfo ENOTFOUND github.com')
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
    releaseFeed.failure = null
    releaseFeed.override = { state: 'unavailable', tags: [], unavailableReason: 'feed' }
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_RETRY_MS * 2)
    expect(feed).toHaveBeenCalledTimes(3)
    expect(updater.getUpdateStatus()).toBe(statusBefore)

    // Back online: the next retry refreshes the offer.
    releaseFeed.override = null
    ship287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_RETRY_MS * 4)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })
  })

  it('caps the failure backoff at the probe interval', async () => {
    const updater = createUpdater()
    await offer286(updater)
    releaseFeed.failure = new Error('offline')
    for (let probes = 0; probes < 9; probes += 1) {
      await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    }
    const calls = feed.mock.calls.length
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(feed.mock.calls.length).toBe(calls + 1)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  })

  it('keeps the offer, its feed and its download target when the refresh check fails', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const statusBefore = updater.getUpdateStatus()

    ship287()
    nativeTags.set('v1.4.287', {
      fail: 'Cannot find latest-mac.yml in the latest release artifacts'
    })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(updater.getUpdateStatus()).toBe(statusBefore)
    expect(sentStatuses).toEqual([])
    // No fallback feed below the offer is ever tried; the offer's own feed is restored.
    expect(
      jsUpdater.setFeedURL.mock.calls.map(([options]) => options.url.split('/').pop())
    ).toEqual(['v1.4.287', 'v1.4.286'])
    // A failed refresh retries on the short backoff.
    expect(updater.nextProbeAt()).toBe(Date.now() + PENDING_OFFER_PROBE_RETRY_MS)

    updater.downloadUpdate()
    expect(native.downloads).toEqual(['1.4.286'])
  })

  it('re-confirms the offer and its download target when native reports no update', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const statusBefore = updater.getUpdateStatus()

    ship287()
    // e.g. a staged rollout that excludes this install; the answer may also drop native's cache.
    nativeTags.set('v1.4.287', { notAvailable: true })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(updater.getUpdateStatus()).toBe(statusBefore)
    expect(sentStatuses).toEqual([])
    expect(feedUrlTag()).toBe('v1.4.286')
    expect(updater.nextProbeAt()).toBe(Date.now() + PENDING_OFFER_PROBE_INTERVAL_MS)

    updater.downloadUpdate()
    expect(native.downloads).toEqual(['1.4.286'])
  })

  it('never lets a refresh move the offer down, even when native reports an older release', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const statusBefore = updater.getUpdateStatus()

    ship287()
    // The pinned 287 feed's manifest claims an older build; native caches it before we can refuse it.
    nativeTags.set('v1.4.287', { version: '1.4.286-rc.1' })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(updater.getUpdateStatus()).toBe(statusBefore)
    expect(sentStatuses).toEqual([])
    // The offer's own feed is re-checked so the download target is the card's release again.
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
    expect(feedUrlTag()).toBe('v1.4.286')
    updater.downloadUpdate()
    expect(native.downloads).toEqual(['1.4.286'])
  })

  it.each<[string, NativeTag]>([
    ['an older release', { version: '1.4.286-rc.1' }],
    ['no update', { notAvailable: true }]
  ])(
    'drops the offer for a fresh check when native reports %s and the offer cannot be re-confirmed',
    async (_label, behavior) => {
      const updater = createUpdater()
      await offer286(updater)

      ship287()
      nativeTags.set('v1.4.287', behavior)
      nativeTags.set('v1.4.286', { fail: 'net::ERR_INTERNET_DISCONNECTED' })
      await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

      expect(updater.getUpdateStatus()).toEqual({ state: 'idle' })
      updater.downloadUpdate()
      expect(native.downloads).toEqual([])
    }
  )

  it('never refreshes to a ready release at or below the offer', async () => {
    const updater = createUpdater()
    await offer286(updater)

    // A last-good tag from the running version's view, or a prerelease fallback, may sit below the offer.
    for (const override of [
      { state: 'not-ready', tags: [], lastGoodTag: 'v1.4.285' },
      { state: 'ready', tags: ['v1.4.286'] },
      { state: 'ready', tags: ['v1.4.286-rc.1'] }
    ] satisfies FetchNewerReleaseTagsResult[]) {
      releaseFeed.override = override
      await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    }

    expect(feed).toHaveBeenCalledTimes(3)
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  })

  it('respects the update delay and channel without touching delay state', async () => {
    const updater = createUpdater({ getUpdateDelayDays: () => 3 })
    await offer286(updater)
    updater.holdDelayState('1.4.288')
    updater.includePrereleases()
    const delayStateBefore = updater.delayState()
    jsUpdater.setFeedURL.mockClear()

    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(feed).toHaveBeenCalledTimes(1)
    expect(feed.mock.calls[0]?.[0]).toBe(APP_VERSION)
    expect(feed.mock.calls[0]?.[2]).toMatchObject({
      includePrerelease: true,
      minReleaseAgeMs: 3 * 24 * 60 * 60 * 1000,
      minExclusiveVersion: '1.4.286'
    })
    expect(updater.delayState()).toEqual(delayStateBefore)
    expect(jsUpdater.setFeedURL).not.toHaveBeenCalled()
  })

  it('treats an unknown release age under a delay as a failed probe', async () => {
    const updater = createUpdater({ getUpdateDelayDays: () => 3 })
    await offer286(updater)

    // Without release ages the delay cannot be proven, so the newer tag must not be offered.
    feed.mockImplementationOnce(async () => ({ state: 'ready', tags: ['v1.4.287'] }))
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(feed).toHaveBeenCalledTimes(1)
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
    expect(updater.nextProbeAt()).toBe(Date.now() + PENDING_OFFER_PROBE_RETRY_MS)
  })

  it.each<[string, (updater: TestUpdater) => void]>([
    ['downloaded', (updater) => updater.publish({ state: 'downloaded', version: '1.4.286' })],
    [
      'downloading',
      (updater) => updater.publish({ state: 'downloading', percent: 10, version: '1.4.286' })
    ],
    [
      'automatic download',
      (updater) =>
        updater.publish({
          state: 'available',
          version: '1.4.290',
          changelog: null,
          automaticDownload: true
        })
    ],
    [
      'externally managed',
      (updater) =>
        updater.publish({
          state: 'available',
          version: '1.4.290',
          changelog: null,
          externallyManaged: true
        })
    ],
    [
      'team-required',
      (updater) =>
        updater.publish({
          state: 'available',
          version: '1.4.290',
          changelog: null,
          requiredByTeam: true
        })
    ],
    [
      'pinned build',
      (updater) => {
        updater.enterPinnedBuild()
        updater.publish({ state: 'available', version: '1.4.290', changelog: null })
      }
    ],
    [
      'local build',
      (updater) => {
        updater.enterLocalBuild()
        updater.publish({ state: 'available', version: '1.4.290', changelog: null })
      }
    ]
  ])('never probes a %s status', async (_label, enter) => {
    const updater = createUpdater()
    await offer286(updater)
    enter(updater)
    expect(updater.isProbeArmed()).toBe(false)

    ship287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS * 3)
    app.emit('browser-window-focus')
    await vi.advanceTimersByTimeAsync(0)
    expect(feed).not.toHaveBeenCalled()
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('never probes in an unpackaged build', async () => {
    const updater = createUpdater()
    await offer286(updater)
    packaging.packaged = false

    ship287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS * 3)
    expect(feed).not.toHaveBeenCalled()
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  })

  it("never supersedes a paired client's exact release target", async () => {
    const updater = createUpdater()
    updater.checkForUpdatesFromMenu({ targetTag: 'v1.4.286' })
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
    expect(updater.isProbeArmed()).toBe(false)
    feed.mockClear()

    ship287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS * 3)
    expect(feed).not.toHaveBeenCalled()

    // A later routine check clears the exact target, and its offer is probed again.
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })
    expect(updater.isProbeArmed()).toBe(true)
  })

  it('probes an overdue offer on focus or wake, but not before it is due', async () => {
    const updater = createUpdater()
    await offer286(updater)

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
    updater.publish({ state: 'not-available' })

    vi.setSystemTime(Date.now() + PENDING_OFFER_PROBE_INTERVAL_MS * 5)
    app.emit('browser-window-focus')
    await vi.advanceTimersByTimeAsync(0)
    expect(feed).not.toHaveBeenCalled()
    expect(jsUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('defers a probe that comes due while another check is in flight', async () => {
    const updater = createUpdater()
    await offer286(updater)
    let releaseFeedCall: (() => void) | undefined
    feed.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseFeedCall = () => resolve({ state: 'no-newer', tags: [] })
        })
    )
    // A routine check is preflighting when the probe comes due.
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS - 1)
    updater.checkForUpdates()
    feed.mockClear()
    await vi.advanceTimersByTimeAsync(1)
    expect(feed).not.toHaveBeenCalled()
    expect(updater.nextProbeAt()).toBe(Date.now() + PENDING_OFFER_PROBE_RETRY_MS)
    releaseFeedCall?.()
  })

  it('queues Update, Check for Updates and the daily check behind an in-flight refresh', async () => {
    const updater = createUpdater()
    await offer286(updater)
    let openGate: (() => void) | undefined
    ship287()
    nativeTags.set('v1.4.287', { gate: new Promise((resolve) => (openGate = resolve)) })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)

    updater.checkForUpdatesFromMenu()
    updater.downloadUpdate()
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)
    // None of them started their own native check or touched the card.
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(native.downloads).toEqual([])
    expect(sentStatuses).toEqual([])

    openGate?.()
    await vi.advanceTimersByTimeAsync(0)
    // The queued Update downloads the confirmed replacement.
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.287' })
    expect(native.downloads).toEqual(['1.4.287'])
  })

  it('runs a Check for Updates queued behind a refresh once it settles', async () => {
    const updater = createUpdater()
    await offer286(updater)
    let openGate: (() => void) | undefined
    ship287()
    nativeTags.set('v1.4.287', {
      notAvailable: true,
      gate: new Promise((resolve) => (openGate = resolve))
    })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    updater.checkForUpdatesFromMenu()
    expect(sentStatuses).toEqual([])
    openGate?.()
    await vi.advanceTimersByTimeAsync(0)

    // The refresh, its re-confirmation of the kept offer, then the queued check.
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(3)
    expect(sentStatuses[0]).toEqual({ state: 'checking', userInitiated: true })
  })

  it('drops a probe result once the user acts on the offer', async () => {
    const updater = createUpdater()
    await offer286(updater)
    let resolveProbe: ((value: FetchNewerReleaseTagsResult) => void) | undefined
    feed.mockImplementationOnce(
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
    expect(native.downloads).toEqual(['1.4.286'])
  })

  it('clears the probe timer when the offer is acted on or checks are turned off', async () => {
    let mode: 'notify' | 'off' = 'notify'
    const updater = createUpdater({ getAutomaticUpdateMode: () => mode })
    await offer286(updater)
    expect(updater.isProbeArmed()).toBe(true)

    mode = 'off'
    updater.applyAutomaticUpdatesSetting()
    expect(updater.isProbeArmed()).toBe(false)
    ship287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS * 2)
    expect(feed).not.toHaveBeenCalled()

    // Turning checks back on resumes probing the offer still on screen.
    mode = 'notify'
    updater.applyAutomaticUpdatesSetting()
    expect(updater.isProbeArmed()).toBe(true)

    updater.downloadUpdate()
    expect(updater.isProbeArmed()).toBe(false)
    expect(updater.nextProbeAt()).toBeNull()
  })

  it('withdraws the offer and runs queued work when the refresh check hangs', async () => {
    const updater = createUpdater()
    await offer286(updater)
    ship287()
    nativeTags.set('v1.4.287', { gate: new Promise<void>(() => {}) })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    updater.checkForUpdatesFromMenu()

    // Node clamps the queued check's zero-delay timer to 1 ms.
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_REFRESH_TIMEOUT_MS + 1)
    // The hung check may still cache a release later, so the card cannot promise its download.
    expect(sentStatuses.slice(0, 2)).toEqual([
      { state: 'idle' },
      { state: 'checking', userInitiated: true }
    ])
  })

  it('drops the offer when its feed cannot be restored after a failed refresh', async () => {
    const updater = createUpdater()
    await offer286(updater)
    ship287()
    nativeTags.set('v1.4.287', { fail: 'net::ERR_TIMED_OUT' })
    native.rejectFeedTag = 'v1.4.286'
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    expect(updater.getUpdateStatus()).toEqual({ state: 'idle' })
    updater.downloadUpdate()
    expect(native.downloads).toEqual([])
  })

  it('re-confirms the offer instead of publishing when the policy changes mid-refresh', async () => {
    let delayDays = 0
    const updater = createUpdater({ getUpdateDelayDays: () => delayDays })
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    delayDays = 3
    open()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
    expect(sentStatuses).toEqual([])
    expect(feedUrlTag()).toBe('v1.4.286')
    updater.downloadUpdate()
    expect(native.downloads).toEqual(['1.4.286'])
  })

  it('auto-downloads the replacement for an offer a manual check left behind', async () => {
    const updater = createUpdater({ getAutomaticUpdateMode: () => 'auto' })
    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
    expect(native.downloads).toEqual([])

    ship287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.287' })
    expect(native.downloads).toEqual(['1.4.287'])
  })

  it('reports busy to paired update requests while a refresh runs', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    const busy = /remoteUpdateBusy|already updating/
    const targetCheck = () => updater.checkForRemoteServerUpdate('rt', { targetTag: 'v1.4.286' })
    expect(thrownMessage(targetCheck)).toMatch(busy)
    expect(thrownMessage(() => updater.downloadRemoteServerUpdate('rt'))).toMatch(busy)
    open()
    await vi.advanceTimersByTimeAsync(0)
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    expect(native.downloads).toEqual([])
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })
  })

  it('replays a daily check that came due during a refresh once it settles', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const open = gate287({ notAvailable: true })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    lastUpdateCheckAt = Date.now() - AUTO_UPDATE_CHECK_INTERVAL_MS
    powerMonitor.emit('resume')
    await vi.advanceTimersByTimeAsync(0)
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
    open()
    await vi.advanceTimersByTimeAsync(0)
    // The refresh, its re-confirmation of the kept offer, then the replayed daily check.
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(3)
  })

  it('commits a nudge that arrives during a refresh only once its check starts', async () => {
    const setPendingUpdateNudgeId = vi.fn()
    const updater = createUpdater({ setPendingUpdateNudgeId })
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    nudgeCampaign.nudge = { id: 'nudge-1' }
    await updater.checkNudgeNow()
    expect(setPendingUpdateNudgeId).not.toHaveBeenCalledWith('nudge-1')
    expect(sentChannels).not.toContain('updater:clearDismissal')
    open()
    await vi.advanceTimersByTimeAsync(0)
    expect(setPendingUpdateNudgeId).toHaveBeenCalledWith('nudge-1')
    expect(sentChannels).toContain('updater:clearDismissal')
    // The refresh, then the nudge's own check.
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('backs off repeated refresh failures instead of retrying on every probe', async () => {
    const updater = createUpdater()
    await offer286(updater)
    ship287()
    nativeTags.set('v1.4.287', { fail: 'HttpError: 503' })
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    for (const factor of [1, 2, 4]) {
      expect(updater.nextProbeAt()).toBe(Date.now() + PENDING_OFFER_PROBE_RETRY_MS * factor)
      await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_RETRY_MS * factor)
    }
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(4)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  })

  it('keeps an exact release target unprobed after a held routine check', async () => {
    const updater = createUpdater({ getUpdateDelayDays: () => 3 })
    updater.checkForUpdatesFromMenu({ targetTag: 'v1.4.286' })
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })

    // Everything newer is inside the delay, so the routine check ends without a new offer.
    releaseFeed.override = {
      state: 'no-newer',
      tags: [],
      releaseDelay: {
        heldRelease: { tag: 'v1.4.287', version: '1.4.287', releasedAt: Date.now() },
        isTagOldEnough: () => false
      }
    }
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(0)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
    updater.applyAutomaticUpdatesSetting()
    expect(updater.isProbeArmed()).toBe(false)
  })
})
