// A real updater wired to the pending-offer doubles. Test files must mock electron, the updater
// loader and the release feed (see updater-pending-offer-probe.test.ts) before importing this.
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { app, autoUpdater, powerMonitor } from 'electron'
import type { BrowserWindow } from 'electron'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { UpdaterSetup, type UpdaterSetupOptions } from './updater-setup'
import { compareVersions } from '../releases/updater-fallback'
import {
  fetchNewerReleaseTagsWithReadiness,
  type FetchNewerReleaseTagsResult
} from '../releases/updater-prerelease-feed'
import { beginMacUpdateDownload } from '../mac-install/updater-mac-install'
import {
  jsUpdater,
  native,
  nativeTags,
  resetNativeDoubles,
  type NativeTag
} from './updater-pending-offer-native.test-fixture'

/** Subclass seam: exposes the protected state these tests drive, without casts. */
export class TestUpdater extends UpdaterSetup {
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
  hasDeferredBackgroundCheck(): boolean {
    return this.deferredBackgroundCheck !== null
  }
  checkNudgeNow(): Promise<void> {
    this.lastNudgeCheckAt = Number.NEGATIVE_INFINITY
    return this.checkForUpdateNudge()
  }
}

/** The release feed double: what the probe and a routine check's preflight read. */
export const feed = vi.mocked(fetchNewerReleaseTagsWithReadiness)
export const releaseFeed: {
  releases: string[]
  failure: Error | null
  override: FetchNewerReleaseTagsResult | null
} = { releases: ['1.4.286'], failure: null, override: null }

/** What the main window received, and the persisted last-check time. */
export const host: {
  statuses: UpdateStatus[]
  channels: string[]
  lastUpdateCheckAt: number | null
} = { statuses: [], channels: [], lastUpdateCheckAt: null }

export const REMOTE_BUSY = /remoteUpdateBusy|already updating/

export function createUpdater(opts: UpdaterSetupOptions = {}): TestUpdater {
  const window = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      send: (channel: string, status: UpdateStatus) => {
        host.channels.push(channel)
        if (channel === 'updater:status') {
          host.statuses.push(status)
        }
      }
    }
  }
  const updater = new TestUpdater()
  updater.setupAutoUpdater(null, {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the updater only sends status through webContents
    getMainWindow: () => window as unknown as BrowserWindow,
    getLastUpdateCheckAt: () => host.lastUpdateCheckAt,
    setLastUpdateCheckAt: (timestamp) => {
      host.lastUpdateCheckAt = timestamp
    },
    ...opts
  })
  return updater
}

/** Publishes an unacted 286 offer from a routine background check. */
export async function offer286(updater: TestUpdater): Promise<void> {
  releaseFeed.releases = ['1.4.286']
  updater.checkForUpdates()
  await vi.advanceTimersByTimeAsync(0)
  expect(updater.getUpdateStatus()).toMatchObject({ state: 'available', version: '1.4.286' })
  expect(native.cached?.version).toBe('1.4.286')
  feed.mockClear()
  jsUpdater.checkForUpdates.mockClear()
  jsUpdater.setFeedURL.mockClear()
  native.launchedTags = []
  host.statuses = []
}

export function ship287(): void {
  releaseFeed.releases = ['1.4.287', '1.4.286']
}

export function feedUrlTag(): string {
  return native.feedUrl.slice(native.feedUrl.lastIndexOf('/') + 1)
}

/** Ships 287 and holds the refresh's native check of it until the returned opener runs. */
export function gate287(behavior: NativeTag = {}): () => void {
  let open: (() => void) | undefined
  nativeTags.set('v1.4.287', { ...behavior, gate: new Promise((resolve) => (open = resolve)) })
  ship287()
  return () => open?.()
}

export function thrownMessage(call: () => unknown): string {
  try {
    call()
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
  return 'no error'
}

/** Call once at the top of each test file. */
export function installPendingOfferUpdaterHarness(): void {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 })
    resetNativeDoubles()
    host.lastUpdateCheckAt = Date.now()
    host.statuses = []
    host.channels = []
    releaseFeed.releases = ['1.4.286']
    releaseFeed.failure = null
    releaseFeed.override = null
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
}
