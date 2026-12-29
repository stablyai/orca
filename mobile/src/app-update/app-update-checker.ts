import type { AppUpdatePreferences, KnownAppUpdate } from '../storage/app-update-preferences'
import { EMPTY_APP_UPDATE_PREFERENCES } from '../storage/app-update-preferences'
import type { AppUpdateSource } from './app-update-source'
import { isNewerReleaseVersion } from './app-update-source'
import { createListenerSet } from '../../../src/shared/collections/listener-set'

const APP_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000
const APP_UPDATE_RETRY_INTERVAL_MS = 60 * 60 * 1000
const APP_UPDATE_CHECK_TIMEOUT_MS = 8000

type TimerHandle = ReturnType<typeof setTimeout>

export type AppUpdateCheckOutcome = 'available' | 'up-to-date' | 'failed'

export type AppUpdateState = {
  readonly lastCheckedAt: number | null
  /** Newer than the installed binary; recomputed from `latest`, so installing it clears this. */
  readonly available: KnownAppUpdate | null
  readonly dismissedVersion: string | null
  readonly checking: boolean
}

/** Stable identifier for dismissal: semantic version when known, else Google Play versionCode. */
export function appUpdateDismissKey(update: KnownAppUpdate): string {
  return update.version || (update.versionCode !== undefined ? String(update.versionCode) : '')
}

/** The update home should offer: dismissal hides only the release that was dismissed. */
export function undismissedAppUpdate(state: AppUpdateState): KnownAppUpdate | null {
  if (!state.available) {
    return null
  }
  const key = appUpdateDismissKey(state.available)
  return key && key !== state.dismissedVersion ? state.available : null
}

function sourceAcceptsUpdate(source: AppUpdateSource, latest: KnownAppUpdate): boolean {
  if (source.acceptsStored) {
    return source.acceptsStored(latest)
  }
  return latest.version !== '' && latest.versionCode === undefined
}

function isNewerKnownAppUpdate(
  latest: KnownAppUpdate,
  installedVersion: string | null,
  installedVersionCode: number | null
): boolean {
  if (latest.version) {
    return installedVersion !== null && isNewerReleaseVersion(latest.version, installedVersion)
  }
  return (
    latest.versionCode !== undefined &&
    installedVersionCode !== null &&
    latest.versionCode > installedVersionCode
  )
}

function activeDismissedKey(
  dismissed: string | null,
  installedVersion: string | null,
  installedVersionCode: number | null
): string | null {
  if (!dismissed) {
    return null
  }
  if (/^\d+$/.test(dismissed)) {
    return installedVersionCode !== null && Number(dismissed) <= installedVersionCode
      ? null
      : dismissed
  }
  return installedVersion !== null && !isNewerReleaseVersion(dismissed, installedVersion)
    ? null
    : dismissed
}

export type AppUpdateCheckerDeps = {
  source: AppUpdateSource | null
  installedVersion: string | null
  installedVersionCode?: number | null
  now: () => number
  setTimer: (run: () => void, delayMs: number) => TimerHandle
  clearTimer: (handle: TimerHandle) => void
  subscribeForeground: (onForeground: () => void) => () => void
  loadPreferences: () => Promise<AppUpdatePreferences>
  saveCheck: (checkedAt: number, latest: KnownAppUpdate | null) => Promise<void>
  saveDismissedVersion: (version: string) => Promise<void>
}

export function createAppUpdateChecker(deps: AppUpdateCheckerDeps) {
  let prefs = EMPTY_APP_UPDATE_PREFERENCES
  let loaded: Promise<void> | null = null
  let inFlight: Promise<AppUpdateCheckOutcome> | null = null
  let nextDueAt = 0
  let timer: TimerHandle | null = null
  let activeStarts = 0
  let snapshot = buildSnapshot()
  const listeners = createListenerSet()

  function buildSnapshot(): AppUpdateState {
    const latest = prefs.latest
    const installedVersionCode = deps.installedVersionCode ?? null
    const available =
      deps.source &&
      latest &&
      sourceAcceptsUpdate(deps.source, latest) &&
      isNewerKnownAppUpdate(latest, deps.installedVersion, installedVersionCode)
        ? latest
        : null
    return {
      lastCheckedAt: prefs.lastCheckedAt,
      available,
      dismissedVersion: activeDismissedKey(
        prefs.dismissedVersion,
        deps.installedVersion,
        installedVersionCode
      ),
      checking: inFlight !== null
    }
  }

  function publish(): void {
    snapshot = buildSnapshot()
    listeners.notify()
  }

  function clearScheduled(): void {
    if (timer !== null) {
      deps.clearTimer(timer)
      timer = null
    }
  }

  function schedule(dueAt: number): void {
    nextDueAt = dueAt
    clearScheduled()
    if (activeStarts > 0) {
      timer = deps.setTimer(
        () => {
          timer = null
          // The timer is the due time; re-reading the wall clock would stall on a clock step back.
          if (activeStarts > 0 && inFlight === null) {
            void checkNow()
          }
        },
        Math.max(0, dueAt - deps.now())
      )
    }
  }

  /** The stored state is read once; every check and dismissal waits for it, so none is overwritten. */
  function ensureLoaded(): Promise<void> {
    loaded ??= deps.loadPreferences().then((stored) => {
      const incompatibleLatest =
        deps.source !== null &&
        stored.latest !== null &&
        !sourceAcceptsUpdate(deps.source, stored.latest)
      prefs = incompatibleLatest ? { ...stored, latest: null } : stored
      // A stored check time ahead of the clock (clock since corrected) or a release cached by a
      // different channel means this channel should check promptly.
      const checkedAt = stored.lastCheckedAt
      nextDueAt =
        incompatibleLatest || checkedAt === null || checkedAt > deps.now()
          ? 0
          : checkedAt + APP_UPDATE_CHECK_INTERVAL_MS
      publish()
      if (incompatibleLatest && checkedAt !== null) {
        return deps.saveCheck(checkedAt, null).catch(() => {})
      }
      return undefined
    })
    return loaded
  }

  function runIfDue(): void {
    void ensureLoaded().then(() => {
      if (activeStarts > 0 && inFlight === null && deps.now() >= nextDueAt) {
        void checkNow()
      }
    })
  }

  async function runCheck(source: AppUpdateSource, installed: string) {
    await ensureLoaded()
    const controller = new AbortController()
    // Why race: the bound holds even for a request that does not honour the signal.
    const timedOut = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(new Error('update check timed out')))
    })
    const timeout = deps.setTimer(() => controller.abort(), APP_UPDATE_CHECK_TIMEOUT_MS)
    try {
      const result = await Promise.race([source.check(installed, controller.signal), timedOut])
      const checkedAt = deps.now()
      const latest: KnownAppUpdate | null =
        result.kind === 'available'
          ? {
              version: result.version,
              ...(result.versionCode !== undefined ? { versionCode: result.versionCode } : {}),
              url: result.url
            }
          : null
      prefs = { ...prefs, lastCheckedAt: checkedAt, latest }
      schedule(checkedAt + APP_UPDATE_CHECK_INTERVAL_MS)
      await deps.saveCheck(checkedAt, latest).catch(() => {})
      return latest ? 'available' : 'up-to-date'
    } catch {
      schedule(deps.now() + APP_UPDATE_RETRY_INTERVAL_MS)
      return 'failed'
    } finally {
      deps.clearTimer(timeout)
    }
  }

  /** Runs now whatever the cadence says; joins a check already in flight. */
  function checkNow(): Promise<AppUpdateCheckOutcome> {
    const { source, installedVersion, installedVersionCode = null } = deps
    if (!source || (!installedVersion && installedVersionCode === null)) {
      return Promise.resolve('failed')
    }
    if (inFlight === null) {
      inFlight = runCheck(source, installedVersion ?? '').finally(() => {
        inFlight = null
        publish()
      })
      publish()
    }
    return inFlight
  }

  /** Cold start: reads what the last run saw, then checks only if the cadence says it is due. */
  function start(): () => void {
    let active = true
    activeStarts += 1
    const unsubscribe = deps.subscribeForeground(runIfDue)
    void ensureLoaded().then(() => {
      if (active && inFlight === null) {
        schedule(nextDueAt)
      }
    })
    return () => {
      if (!active) {
        return
      }
      active = false
      activeStarts -= 1
      unsubscribe()
      if (activeStarts === 0) {
        clearScheduled()
      }
    }
  }

  function dismiss(version: string): void {
    void ensureLoaded().then(() => {
      prefs = { ...prefs, dismissedVersion: version }
      publish()
      void deps.saveDismissedVersion(version).catch(() => {})
    })
  }

  return {
    start,
    checkNow,
    dismiss,
    getSnapshot: (): AppUpdateState => snapshot,
    subscribe: listeners.subscribe
  }
}
