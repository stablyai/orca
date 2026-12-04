import { describe, expect, it, vi } from 'vitest'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import {
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  NATIVE_CHECK_STUCK_MESSAGE,
  PENDING_OFFER_PROBE_INTERVAL_MS,
  PENDING_OFFER_REFRESH_TIMEOUT_MS
} from './updater-state'
import {
  jsUpdater,
  native,
  nativeTags,
  nudgeCampaign
} from './updater-pending-offer-native.test-fixture'
import {
  REMOTE_BUSY,
  createUpdater,
  gate287,
  host,
  offer286,
  thrownMessage,
  installPendingOfferUpdaterHarness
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

const STUCK = { state: 'error', message: NATIVE_CHECK_STUCK_MESSAGE, userInitiated: true }

function feedUrlTags(): (string | undefined)[] {
  return jsUpdater.setFeedURL.mock.calls.map(([options]) => options.url.split('/').pop())
}

describe('pending offer refresh ownership', () => {
  it('settles queued work and fails fast while a timed-out native check never settles', async () => {
    const setPendingUpdateNudgeId = vi.fn()
    const updater = createUpdater({ setPendingUpdateNudgeId })
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    // Queued during the bounded wait: the user's Update and Check for Updates, and a routine check.
    updater.downloadUpdate()
    updater.checkForUpdatesFromMenu()
    updater.checkForUpdates()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_REFRESH_TIMEOUT_MS)
    // The card cannot promise a download a late answer may replace, and the waiting user hears why.
    expect(updater.getUpdateStatus()).toEqual(STUCK)
    expect(host.statuses).toEqual([{ state: 'idle' }, STUCK])

    // electron-updater would attach new checks to the hung one, so each fails instead of queueing.
    host.statuses = []
    updater.checkForUpdatesFromMenu()
    updater.checkForUpdatesFromMenu({ localBuild: true })
    updater.checkForUpdatesFromMenu({ targetTag: 'v1.4.286', channel: 'stable' })
    updater.downloadUpdate()
    expect(host.statuses).toEqual([STUCK, STUCK, STUCK, STUCK])
    host.statuses = []
    updater.checkForUpdates()
    nudgeCampaign.nudge = { id: 'nudge-1' }
    await updater.checkNudgeNow()
    expect(host.statuses).toEqual([])
    // Nothing waits for a settlement that may never come.
    expect(updater.hasDeferredBackgroundCheck()).toBe(false)
    expect(thrownMessage(() => updater.checkForRemoteServerUpdate('rt'))).toMatch(REMOTE_BUSY)
    const pinned = () => updater.checkForRemoteServerUpdate('rt', { targetTag: 'v1.4.286' })
    expect(thrownMessage(pinned)).toMatch(REMOTE_BUSY)
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_REFRESH_TIMEOUT_MS)
    expect(native.launchedTags).toEqual(['v1.4.287'])
    expect(setPendingUpdateNudgeId).not.toHaveBeenCalledWith('nudge-1')
    expect(host.channels).not.toContain('updater:clearDismissal')

    // The late answer re-pins the offer's feed and releases the fence with nothing replayed.
    jsUpdater.setFeedURL.mockClear()
    open()
    await vi.advanceTimersByTimeAsync(1)
    expect(feedUrlTags()).toEqual(['v1.4.286'])
    expect(native.launchedTags).toEqual(['v1.4.287'])
    expect(host.statuses).toEqual([])
    expect(thrownMessage(() => updater.checkForRemoteServerUpdate('rt'))).not.toMatch(REMOTE_BUSY)

    updater.checkForUpdatesFromMenu()
    await vi.advanceTimersByTimeAsync(0)
    expect(native.launchedTags).toEqual(['v1.4.287', 'v1.4.287'])
    expect(host.statuses[0]).toEqual({ state: 'checking', userInitiated: true })
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })
  })

  it('retries routine checks on the backoff while a timed-out native check fences them', async () => {
    const updater = createUpdater()
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_REFRESH_TIMEOUT_MS)
    expect(updater.getUpdateStatus()).toEqual({ state: 'idle' })
    // Withdrawing the offer armed a retry; it fires into the fence and re-arms on the backoff.
    await vi.advanceTimersByTimeAsync(AUTO_UPDATE_RETRY_INTERVAL_MS)
    expect(native.launchedTags).toEqual(['v1.4.287'])

    open()
    await vi.advanceTimersByTimeAsync(2 * AUTO_UPDATE_RETRY_INTERVAL_MS)
    // Not a day later: the doubled retry launches the routine check once the fence clears.
    expect(native.launchedTags).toEqual(['v1.4.287', 'v1.4.287'])
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.287' })
  })

  it('starts the automatic download once a refresh settles after auto mode is turned on', async () => {
    let mode: AutomaticUpdateMode = 'notify'
    const updater = createUpdater({ getAutomaticUpdateMode: () => mode })
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)

    mode = 'auto'
    updater.applyAutomaticUpdatesSetting()
    expect(native.downloads).toEqual([])
    open()
    await vi.advanceTimersByTimeAsync(0)
    // The mode change invalidates the refresh's candidate; the re-confirmed offer downloads now.
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.286' })
    expect(native.downloads).toEqual(['1.4.286'])
  })

  it('leaves a deferred nudge uncommitted when update checks are turned off first', async () => {
    let mode: AutomaticUpdateMode = 'notify'
    const setPendingUpdateNudgeId = vi.fn()
    const updater = createUpdater({ getAutomaticUpdateMode: () => mode, setPendingUpdateNudgeId })
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    nudgeCampaign.nudge = { id: 'nudge-1' }
    await updater.checkNudgeNow()

    mode = 'off'
    updater.applyAutomaticUpdatesSetting()
    open()
    await vi.advanceTimersByTimeAsync(1)
    expect(setPendingUpdateNudgeId).not.toHaveBeenCalledWith('nudge-1')
    expect(host.channels).not.toContain('updater:clearDismissal')
    // The refresh and its re-confirmation; no nudge check.
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(2)
  })

  it('leaves a deferred nudge uncommitted when a queued Update runs first', async () => {
    const setPendingUpdateNudgeId = vi.fn()
    const updater = createUpdater({ setPendingUpdateNudgeId })
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    nudgeCampaign.nudge = { id: 'nudge-1' }
    await updater.checkNudgeNow()
    updater.downloadUpdate()

    open()
    await vi.advanceTimersByTimeAsync(1)
    expect(updater.getUpdateStatus()).toMatchObject({ state: 'downloading', version: '1.4.287' })
    expect(setPendingUpdateNudgeId).not.toHaveBeenCalledWith('nudge-1')
    expect(host.channels).not.toContain('updater:clearDismissal')
    expect(jsUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it('leaves a deferred nudge uncommitted when a queued Check for Updates runs first', async () => {
    const setPendingUpdateNudgeId = vi.fn()
    const updater = createUpdater({ setPendingUpdateNudgeId })
    await offer286(updater)
    const open = gate287()
    await vi.advanceTimersByTimeAsync(PENDING_OFFER_PROBE_INTERVAL_MS)
    nudgeCampaign.nudge = { id: 'nudge-1' }
    await updater.checkNudgeNow()
    updater.checkForUpdatesFromMenu()

    open()
    // The user's check is still answering when the nudge replays behind it.
    nativeTags.set('v1.4.287', { gate: new Promise<void>(() => {}) })
    await vi.advanceTimersByTimeAsync(1)
    expect(host.statuses).toContainEqual({ state: 'checking', userInitiated: true })
    expect(setPendingUpdateNudgeId).not.toHaveBeenCalledWith('nudge-1')
    expect(host.channels).not.toContain('updater:clearDismissal')
  })
})
