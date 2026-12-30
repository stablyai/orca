// Regression tests for Play Store versionCode update checks, 6h cadence, dismissal/clear-on-install,
// and openAppUpdate error propagation.
import { describe, expect, it, vi } from 'vitest'

vi.mock('expo-constants', () => ({
  default: { expoConfig: { version: '0.0.87', android: { versionCode: 51 } } }
}))
vi.mock('expo-linking', () => ({ openURL: vi.fn() }))
vi.mock('react-native', () => ({
  AppState: { addEventListener: () => ({ remove: () => {} }) },
  Platform: { OS: 'android' }
}))
vi.mock('../../modules/orca-play-store-presence/src', () => ({
  OrcaPlayStorePresence: null
}))
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    multiGet: async () => [
      ['orca:appUpdate:lastCheckedAt', null],
      ['orca:appUpdate:latest', null],
      ['orca:appUpdate:dismissedVersion', null]
    ],
    multiSet: async () => {},
    setItem: async () => {},
    removeItem: async () => {},
    getItem: async () => null
  }
}))

import type { AppUpdatePreferences, KnownAppUpdate } from '../storage/app-update-preferences'
import {
  appUpdateDismissKey,
  createAppUpdateChecker,
  undismissedAppUpdate
} from './app-update-checker'
import { openAppUpdate } from './app-update-runtime'
import { createPlayStoreUpdateSource, GOOGLE_PLAY_LISTING_URL } from './play-store-update-source'

const SIX_HOURS_MS = 6 * 60 * 60 * 1000
const ONE_HOUR_MS = 60 * 60 * 1000
const CHECK_TIMEOUT_MS = 8000

function fakeTimerHandle(): ReturnType<typeof setTimeout> {
  const handle = setTimeout(() => {}, 0)
  clearTimeout(handle)
  return handle
}

describe('createPlayStoreUpdateSource', () => {
  it('returns an available versionless Play update only when availableVersionCode exceeds installed', async () => {
    const controller = new AbortController()
    const newer = createPlayStoreUpdateSource(async () => 52, 51)
    expect(await newer.check('0.0.87', controller.signal)).toEqual({
      kind: 'available',
      version: '',
      versionCode: 52,
      url: GOOGLE_PLAY_LISTING_URL
    })

    const same = createPlayStoreUpdateSource(async () => 51, 51)
    expect(await same.check('0.0.87', controller.signal)).toEqual({ kind: 'current' })

    const older = createPlayStoreUpdateSource(async () => 50, 51)
    expect(await older.check('0.0.87', controller.signal)).toEqual({ kind: 'current' })

    const none = createPlayStoreUpdateSource(async () => null, 51)
    expect(await none.check('0.0.87', controller.signal)).toEqual({ kind: 'current' })
  })
})

describe('createAppUpdateChecker', () => {
  it('checks on foreground at 6h cadence with 0 idle background timer wakeups and 0 extra reads', async () => {
    let clock = 1_000_000
    const foregroundListeners: (() => void)[] = []
    const scheduledDelays: number[] = []
    const clearedHandles: ReturnType<typeof setTimeout>[] = []
    const check = vi.fn(async () => ({ kind: 'current' as const }))
    const loadPreferences = vi.fn(async () => ({
      lastCheckedAt: clock,
      latest: null,
      dismissedVersion: null
    }))

    const checker = createAppUpdateChecker({
      source: { check },
      installedVersion: '0.0.87',
      installedVersionCode: 51,
      now: () => clock,
      setTimer: (_run, delayMs) => {
        scheduledDelays.push(delayMs)
        return fakeTimerHandle()
      },
      clearTimer: (handle) => {
        clearedHandles.push(handle)
      },
      subscribeForeground: (cb) => {
        foregroundListeners.push(cb)
        return () => {
          const index = foregroundListeners.indexOf(cb)
          if (index !== -1) {
            foregroundListeners.splice(index, 1)
          }
        }
      },
      loadPreferences,
      saveCheck: async () => {},
      saveDismissedVersion: async () => {}
    })

    const stop = checker.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(scheduledDelays).toEqual([])
    expect(check).not.toHaveBeenCalled()
    expect(loadPreferences).toHaveBeenCalledTimes(1)

    clock += SIX_HOURS_MS - 1
    for (const listener of foregroundListeners) {
      listener()
    }
    await Promise.resolve()
    expect(check).not.toHaveBeenCalled()
    expect(loadPreferences).toHaveBeenCalledTimes(1)
    expect(scheduledDelays).toEqual([])

    clock += 1
    for (const listener of foregroundListeners) {
      listener()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(check).toHaveBeenCalledTimes(1)
    expect(loadPreferences).toHaveBeenCalledTimes(1)
    // Only the 8s in-flight request timeout is created, and it is cleared on settle.
    expect(scheduledDelays).toEqual([CHECK_TIMEOUT_MS])
    expect(clearedHandles).toHaveLength(1)
    stop()
  })

  it('retries failed checks on foreground after 1h without scheduling idle timers', async () => {
    let clock = 2_000_000
    const foregroundListeners: (() => void)[] = []
    const scheduledDelays: number[] = []
    const check = vi
      .fn<() => Promise<{ kind: 'current' }>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ kind: 'current' })

    const checker = createAppUpdateChecker({
      source: { check },
      installedVersion: '0.0.87',
      installedVersionCode: 51,
      now: () => clock,
      setTimer: (_run, delayMs) => {
        scheduledDelays.push(delayMs)
        return fakeTimerHandle()
      },
      clearTimer: () => {},
      subscribeForeground: (cb) => {
        foregroundListeners.push(cb)
        return () => {
          const index = foregroundListeners.indexOf(cb)
          if (index !== -1) {
            foregroundListeners.splice(index, 1)
          }
        }
      },
      loadPreferences: async () => ({
        lastCheckedAt: null,
        latest: null,
        dismissedVersion: null
      }),
      saveCheck: async () => {},
      saveDismissedVersion: async () => {}
    })

    const stop = checker.start()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(check).toHaveBeenCalledTimes(1)
    expect(scheduledDelays).toEqual([CHECK_TIMEOUT_MS])

    clock += ONE_HOUR_MS - 1
    for (const listener of foregroundListeners) {
      listener()
    }
    await Promise.resolve()
    expect(check).toHaveBeenCalledTimes(1)

    clock += 1
    for (const listener of foregroundListeners) {
      listener()
    }
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(check).toHaveBeenCalledTimes(2)
    expect(scheduledDelays).toEqual([CHECK_TIMEOUT_MS, CHECK_TIMEOUT_MS])

    // After recovery, the 6h cadence applies again on foreground.
    clock += SIX_HOURS_MS - 1
    for (const listener of foregroundListeners) {
      listener()
    }
    await Promise.resolve()
    expect(check).toHaveBeenCalledTimes(2)
    stop()
  })

  it('keys Play dismissal on versionCode, re-offers newer versionCode, and clears once installed catches up', async () => {
    let availableCode: number | null = 52
    let stored: AppUpdatePreferences = {
      lastCheckedAt: null,
      latest: null,
      dismissedVersion: null
    }
    const source = createPlayStoreUpdateSource(async () => availableCode, 51)

    const makeChecker = (installedVersionCode: number) =>
      createAppUpdateChecker({
        source,
        installedVersion: '0.0.87',
        installedVersionCode,
        now: () => 10_000,
        setTimer: () => fakeTimerHandle(),
        clearTimer: () => {},
        subscribeForeground: () => () => {},
        loadPreferences: async () => stored,
        saveCheck: async (checkedAt: number | null, latest: KnownAppUpdate | null) => {
          stored = { ...stored, lastCheckedAt: checkedAt, latest }
        },
        saveDismissedVersion: async (version) => {
          stored = { ...stored, dismissedVersion: version }
        }
      })

    const checker = makeChecker(51)
    expect(await checker.checkNow()).toBe('available')
    const first = undismissedAppUpdate(checker.getSnapshot())
    expect(first).toEqual({ version: '', versionCode: 52, url: GOOGLE_PLAY_LISTING_URL })
    expect(appUpdateDismissKey(first!)).toBe('52')

    checker.dismiss(appUpdateDismissKey(first!))
    await Promise.resolve()
    expect(undismissedAppUpdate(checker.getSnapshot())).toBeNull()
    expect(checker.getSnapshot().available).toEqual(first)

    availableCode = 53
    expect(await checker.checkNow()).toBe('available')
    expect(undismissedAppUpdate(checker.getSnapshot())).toEqual({
      version: '',
      versionCode: 53,
      url: GOOGLE_PLAY_LISTING_URL
    })

    // After installing versionCode 53, stored latest/dismissed clear on launch.
    checker.dismiss('53')
    await Promise.resolve()
    const upgraded = makeChecker(53)
    const stop = upgraded.start()
    await Promise.resolve()
    await Promise.resolve()
    expect(upgraded.getSnapshot().available).toBeNull()
    expect(upgraded.getSnapshot().dismissedVersion).toBeNull()
    stop()
  })

  it('ignores and clears a cached GitHub release on a Google Play install even when Play is unreachable', async () => {
    let stored: AppUpdatePreferences = {
      lastCheckedAt: 9_000,
      latest: {
        version: '0.0.88',
        url: 'https://github.com/stablyai/orca/releases/tag/android-v0.0.88'
      },
      dismissedVersion: null
    }
    const saveCheck = vi.fn(async (checkedAt: number | null, latest: KnownAppUpdate | null) => {
      stored = { ...stored, lastCheckedAt: checkedAt, latest }
    })
    const checker = createAppUpdateChecker({
      source: createPlayStoreUpdateSource(async () => {
        throw new Error('play unavailable')
      }, 51),
      installedVersion: '0.0.87',
      installedVersionCode: 51,
      now: () => 10_000,
      setTimer: () => fakeTimerHandle(),
      clearTimer: () => {},
      subscribeForeground: () => () => {},
      loadPreferences: async () => stored,
      saveCheck,
      saveDismissedVersion: async () => {}
    })

    const stop = checker.start()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(checker.getSnapshot().available).toBeNull()
    expect(checker.getSnapshot().lastCheckedAt).toBeNull()
    expect(undismissedAppUpdate(checker.getSnapshot())).toBeNull()
    expect(saveCheck).toHaveBeenCalledWith(null, null)
    expect(stored.lastCheckedAt).toBeNull()
    expect(stored.latest).toBeNull()

    expect(await checker.checkNow()).toBe('failed')
    expect(undismissedAppUpdate(checker.getSnapshot())).toBeNull()
    stop()

    // Also clear incompatible cached releases when lastCheckedAt is missing/malformed.
    let partialStored: AppUpdatePreferences = {
      lastCheckedAt: null,
      latest: {
        version: '0.0.88',
        url: 'https://github.com/stablyai/orca/releases/tag/android-v0.0.88'
      },
      dismissedVersion: null
    }
    const savePartialCheck = vi.fn(
      async (checkedAt: number | null, latest: KnownAppUpdate | null) => {
        partialStored = { ...partialStored, lastCheckedAt: checkedAt, latest }
      }
    )
    const partialChecker = createAppUpdateChecker({
      source: createPlayStoreUpdateSource(async () => {
        throw new Error('play unavailable')
      }, 51),
      installedVersion: '0.0.87',
      installedVersionCode: 51,
      now: () => 10_000,
      setTimer: () => fakeTimerHandle(),
      clearTimer: () => {},
      subscribeForeground: () => () => {},
      loadPreferences: async () => partialStored,
      saveCheck: savePartialCheck,
      saveDismissedVersion: async () => {}
    })

    const stopPartial = partialChecker.start()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(savePartialCheck).toHaveBeenCalledWith(null, null)
    expect(partialStored.latest).toBeNull()
    stopPartial()
  })

  it('ignores and clears a cached Play update on a non-Play semantic-version channel', async () => {
    let stored: AppUpdatePreferences = {
      lastCheckedAt: 9_000,
      latest: { version: '', versionCode: 52, url: GOOGLE_PLAY_LISTING_URL },
      dismissedVersion: null
    }
    const saveCheck = vi.fn(async (checkedAt: number | null, latest: KnownAppUpdate | null) => {
      stored = { ...stored, lastCheckedAt: checkedAt, latest }
    })
    const checker = createAppUpdateChecker({
      source: { check: async () => ({ kind: 'current' }) },
      installedVersion: '0.0.87',
      installedVersionCode: 51,
      now: () => 10_000,
      setTimer: () => fakeTimerHandle(),
      clearTimer: () => {},
      subscribeForeground: () => () => {},
      loadPreferences: async () => stored,
      saveCheck,
      saveDismissedVersion: async () => {}
    })

    const stop = checker.start()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(checker.getSnapshot().available).toBeNull()
    expect(undismissedAppUpdate(checker.getSnapshot())).toBeNull()
    expect(saveCheck).toHaveBeenNthCalledWith(1, null, null)
    expect(saveCheck).toHaveBeenNthCalledWith(2, 10_000, null)
    expect(stored.latest).toBeNull()
    stop()
  })
})

describe('openAppUpdate', () => {
  it('returns true on success and returns false with a warning instead of swallowing rejections', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await openAppUpdate(GOOGLE_PLAY_LISTING_URL, async () => {})).toBe(true)
      expect(
        await openAppUpdate(GOOGLE_PLAY_LISTING_URL, async () => {
          throw new Error('cannot open url')
        })
      ).toBe(false)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
    }
  })
})
