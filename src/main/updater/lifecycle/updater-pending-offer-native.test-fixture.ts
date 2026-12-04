// Electron and electron-updater doubles shared by the pending-offer tests. This module imports
// neither, so each test file can build its vi.mock factories from it.
import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import { compareVersions } from '../releases/updater-fallback'

export const APP_VERSION = '1.4.285'

export const packaging = { packaged: true }
export const nudgeCampaign: { nudge: { id: string } | null } = { nudge: null }

function createApp(): EventEmitter {
  const app = Object.defineProperty(new EventEmitter(), 'isPackaged', {
    get: () => packaging.packaged
  })
  return Object.assign(app, { getVersion: () => APP_VERSION })
}

export const electronMock = {
  app: createApp(),
  autoUpdater: new EventEmitter(),
  powerMonitor: new EventEmitter(),
  net: {}
}

export type NativeTag = {
  version?: string
  notAvailable?: boolean
  fail?: string
  gate?: Promise<void>
}
type NativeCheckResult = { isUpdateAvailable: boolean; updateInfo: { version: string } }

/** Per-tag behavior of the pinned feed's native check; a gate holds the check open. */
export const nativeTags = new Map<string, NativeTag>()

export const native: {
  feedUrl: string
  /** Native's download target: whatever the last answered check cached. */
  cached: { version: string; feedUrl: string } | null
  downloads: string[]
  /** setFeedURL throws for this tag, as when the feed cannot be re-pinned. */
  rejectFeedTag: string | null
  /** Tags of checks electron-updater actually started; a call made mid-check attaches instead. */
  launchedTags: string[]
  inFlight: Promise<NativeCheckResult> | null
} = {
  feedUrl: '',
  cached: null,
  downloads: [],
  rejectFeedTag: null,
  launchedTags: [],
  inFlight: null
}

async function runNativeCheck(): Promise<NativeCheckResult> {
  const tag = native.feedUrl.slice(native.feedUrl.lastIndexOf('/') + 1)
  native.launchedTags.push(tag)
  jsUpdater.emit('checking-for-update')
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
}

export const jsUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: vi.fn((options: { url: string }) => {
    if (native.rejectFeedTag && options.url.endsWith(`/${native.rejectFeedTag}`)) {
      throw new Error(`cannot pin ${native.rejectFeedTag}`)
    }
    native.feedUrl = options.url
  }),
  // Like electron-updater, a check requested while one runs shares that check's promise.
  checkForUpdates: vi.fn((): Promise<NativeCheckResult> => {
    if (!native.inFlight) {
      const check: Promise<NativeCheckResult> = runNativeCheck().finally(() => {
        if (native.inFlight === check) {
          native.inFlight = null
        }
      })
      native.inFlight = check
    }
    return native.inFlight
  }),
  downloadUpdate: vi.fn(async () => {
    native.downloads.push(native.cached?.version ?? 'none')
    return []
  })
})

export function resetNativeDoubles(): void {
  packaging.packaged = true
  nudgeCampaign.nudge = null
  nativeTags.clear()
  native.feedUrl = ''
  native.cached = null
  native.downloads = []
  native.rejectFeedTag = null
  native.launchedTags = []
  native.inFlight = null
  jsUpdater.checkForUpdates.mockClear()
  jsUpdater.setFeedURL.mockClear()
  jsUpdater.downloadUpdate.mockClear()
}
