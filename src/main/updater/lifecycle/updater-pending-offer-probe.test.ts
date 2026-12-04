import { describe, expect, it, vi } from 'vitest'
import { app, powerMonitor } from 'electron'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  PENDING_OFFER_PROBE_INTERVAL_MS,
  PENDING_OFFER_PROBE_RETRY_MS
} from './updater-state'
import type { FetchNewerReleaseTagsResult } from '../releases/updater-prerelease-feed'
import {
  APP_VERSION,
  jsUpdater,
  native,
  nativeTags,
  nudgeCampaign,
  packaging,
  type NativeTag
} from './updater-pending-offer-native.test-fixture'
import {
  REMOTE_BUSY,
  createUpdater,
  feed,
  feedUrlTag,
  gate287,
  host,
  offer286,
  releaseFeed,
  ship287,
  thrownMessage,
  installPendingOfferUpdaterHarness,
  type TestUpdater
} from './updater-pending-offer-updater.test-fixture'

vi.mock(
  'electron',
  async () => (await import('./updater-pending-offer-native.test-fixture')).electronMock
)
vi.mock('../electron-updater-loader', async () => {
  const { jsUpdater } = await import('./updater-pending-offer-native.test-fixture')
  return { loadElectronAutoUpdater: () => jsUpdater }
})
vi.mock('../nudges/nudge-campaign', async (importOriginal) => {
  const { nudgeCampaign } = await import('./updater-pending-offer-native.test-fixture')
  return { ...(await importOriginal<object>()), fetchNudge: async () => nudgeCampaign.nudge }
})
vi.mock('../mac-install/shipit-leftover-recovery', () => ({
  prepareThisProcessShipItStaging: () => null
}))
vi.mock('../mac-install/macos-shipit-scheduling', () => ({
  configureMacShipItScheduling: () => {}
}))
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

installPendingOfferUpdaterHarness()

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
    expect(host.statuses.map((status) => status.state)).toEqual(['available'])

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
    expect(host.statuses).toEqual([])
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
    expect(host.statuses).toEqual([])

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
    expect(host.statuses).toEqual([])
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
    expect(host.statuses).toEqual([])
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
    expect(host.statuses).toEqual([])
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
    expect(host.statuses).toEqual([])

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
    expect(host.statuses).toEqual([])
    openGate?.()
    await vi.advanceTimersByTimeAsync(0)

    // The refresh, its re-confirmation of the kept offer, then the queued check.
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(3)
    expect(host.statuses[0]).toEqual({ state: 'checking', userInitiated: true })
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
    expect(host.statuses).toEqual([])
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

    const targetCheck = () => updater.checkForRemoteServerUpdate('rt', { targetTag: 'v1.4.286' })
    expect(thrownMessage(targetCheck)).toMatch(REMOTE_BUSY)
    expect(thrownMessage(() => updater.downloadRemoteServerUpdate('rt'))).toMatch(REMOTE_BUSY)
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

    host.lastUpdateCheckAt = Date.now() - AUTO_UPDATE_CHECK_INTERVAL_MS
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
    expect(host.channels).not.toContain('updater:clearDismissal')
    open()
    await vi.advanceTimersByTimeAsync(0)
    expect(setPendingUpdateNudgeId).toHaveBeenCalledWith('nudge-1')
    expect(host.channels).toContain('updater:clearDismissal')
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
