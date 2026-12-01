/**
 * Electron never writes session cookies (no expiry) to a partition's cookie database, so sites
 * that sign in with one sign out on every restart. Chrome keeps them when it restores the last
 * session, and Orca always restores its tabs, so Orca saves them itself and puts them back.
 */
import { session, type Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { CdpCookie } from '../browser-cdp-cookie'
import { cdpCookieScopeKey, openCookieClearStore } from '../browser-cookie-clear-store'
import {
  restoreLeftoverCookies,
  restoreUnpartitionedCookies
} from './browser-session-cookie-unpartitioned-restore'
import { withCookieMutationLock } from '../mutation/cookie-mutation-lock'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import {
  groupByScope,
  sameSavedCookies,
  savedCookiesAfterChanges,
  withoutObservedUnrestored,
  withUnrestoredCookies,
  type ScopeChange
} from './browser-session-cookie-scopes'
import {
  canSealSessionCookies,
  readSessionCookieSnapshot,
  snapshotPath,
  writeSessionCookieSnapshot
} from './browser-session-cookie-snapshot-file'
import {
  cancelPendingSave,
  createSessionCookieTracker,
  pendingSnapshotRemoval,
  pendingSnapshotRemovals,
  queueSnapshotWrite,
  sessionCookieTrackers as trackers,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'

// Chromium commits its own cookie store this often.
const SAVE_DELAY_MS = 30_000
// Finite autonomous retry budget when capture (CDP read or write) keeps failing without new events.
const MAX_CAPTURE_RETRIES = 2
// Each CDP read or partitioned restore opens a hidden renderer; managed profiles are unbounded in number.
const HELPER_TARGET_CONCURRENCY = 2
const helperTargetSlots = new PrioritySemaphore(HELPER_TARGET_CONCURRENCY)
// Lower runs first: a restore holds a page's first load, a save does not.
const RESTORE_PRIORITY = 0
const SAVE_PRIORITY = 1

let quitting = false

type SnapshotTarget = { label: string; filePath: string; partition: string }
type SessionCookieRead = { cookies: CdpCookie[]; observedLive?: CdpCookie[] }

/** Puts back each profile's saved session cookies; tracking starts first so no change is missed. */
export async function restoreBrowserSessionCookies(
  profiles: readonly BrowserSessionProfile[]
): Promise<void> {
  await restoreSnapshotTargets(
    profiles.map((profile) => ({
      label: profile.id,
      filePath: snapshotPath(profile.id),
      partition: profile.partition
    }))
  )
}

export async function restoreSnapshotTargets(targets: readonly SnapshotTarget[]): Promise<void> {
  const prepared = targets.map((snapshotTarget) => {
    const target = session.fromPartition(snapshotTarget.partition)
    // Why before the read: a restored tab's cookie change during a slow read must still be seen.
    const tracker = track(snapshotTarget.filePath, target)
    tracker.reading = true
    return {
      ...snapshotTarget,
      target,
      tracker,
      priorRemoval: pendingSnapshotRemoval(snapshotTarget.filePath)
    }
  })
  const run = runRestoreSnapshotTargets(prepared)
  const restored = run.catch(() => {})
  for (const { tracker } of prepared) {
    tracker.restored = restored
  }
  await run
}

async function runRestoreSnapshotTargets(
  prepared: readonly (SnapshotTarget & {
    target: Session
    tracker: SessionCookieTracker
    priorRemoval: Promise<void> | undefined
  })[]
): Promise<void> {
  const restores = await Promise.all(
    prepared.map(async ({ label, filePath, target, tracker, priorRemoval }) => {
      // A retirement still removing the file finishes first, so this reads nothing it removed.
      await priorRemoval
      const snapshot = await readSessionCookieSnapshot(filePath)
      const saved = snapshot ?? []
      tracker.saved = groupByScope(saved, cdpCookieScopeKey)
      tracker.savedFile = snapshot === null ? 'unread' : 'same'
      if (snapshot === null) {
        tracker.changedScopes.clear()
        console.warn(
          '[browser-session-cookies] Could not read saved cookies for',
          label,
          '- keeping the file; a full cookie clear resets it'
        )
      }
      return { label, target, saved, tracker }
    })
  )
  const current = (tracker: SessionCookieTracker): boolean =>
    trackers.get(tracker.filePath) === tracker
  try {
    await Promise.all(
      restores
        .filter(({ saved, tracker }) => saved.length > 0 && current(tracker))
        .map(async ({ label, target, saved, tracker }) => {
          let leftovers = saved
          try {
            leftovers = await restoreUnpartitionedCookies(target, saved)
          } catch (error) {
            console.warn('[browser-session-cookies] Restore failed for', label, error)
          }
          if (leftovers.length === 0) {
            return
          }
          const release = await helperTargetSlots.acquire(RESTORE_PRIORITY)
          try {
            const missing = current(tracker)
              ? await restoreLeftoverCookies(target, leftovers, label)
              : []
            for (const cookie of missing) {
              const key = cdpCookieScopeKey(cookie)
              if (key) {
                tracker.unrestored.set(key, [...(tracker.unrestored.get(key) ?? []), cookie])
              }
            }
          } finally {
            release()
          }
        })
    )
  } finally {
    for (const { tracker } of restores) {
      tracker.reading = false
      if (tracker.changedScopes.size > 0) {
        scheduleSave(tracker)
      }
    }
  }
}

/** Writes the file, then records what it holds: a failed write must leave the next save something to write. */
export async function writeTrackedSnapshot(
  tracker: SessionCookieTracker,
  cookies: CdpCookie[]
): Promise<void> {
  await writeSessionCookieSnapshot(tracker.filePath, cookies)
  tracker.saved = groupByScope(cookies, cdpCookieScopeKey)
  tracker.savedFile = 'same'
}

/** For a profile created after launch: nothing to restore yet. */
export function trackBrowserSessionCookies(profile: BrowserSessionProfile): void {
  track(snapshotPath(profile.id), session.fromPartition(profile.partition))
}

function track(filePath: string, target: Session): SessionCookieTracker {
  return createSessionCookieTracker(filePath, target, () => quitting, scheduleSave)
}

export function scheduleSave(tracker: SessionCookieTracker): void {
  const fenced = quitting || tracker.reading || tracker.savedFile === 'unread'
  if (!tracker.timer && !tracker.changedDuringSave && !fenced) {
    tracker.timer = setTimeout(
      () => void queueSnapshotWrite(tracker, () => saveSessionCookies(tracker)),
      SAVE_DELAY_MS
    )
  }
}

async function saveSessionCookies(tracker: SessionCookieTracker): Promise<void> {
  tracker.timer = null
  if (tracker.savedFile === 'unread') {
    return
  }
  const rewrite = tracker.savedFile === 'stale' && !tracker.rewriteRetried
  tracker.rewriteRetried ||= rewrite
  const current = !quitting && trackers.get(tracker.filePath) === tracker
  let forced = rewrite
  if (rewrite && tracker.saved.size === 0 && current) {
    forced = false
    await writeTrackedSnapshot(tracker, []).catch((error: unknown) =>
      console.warn('[browser-session-cookies] Save failed:', error)
    )
  }
  if (quitting || trackers.get(tracker.filePath) !== tracker || !canSealSessionCookies()) {
    return
  }
  const changedDuringSave = new Map<string, ScopeChange>()
  tracker.changedDuringSave = changedDuringSave
  try {
    const read = await readSessionCookies(tracker)
    if (read && !quitting && trackers.get(tracker.filePath) === tracker) {
      const nextUnrestored = read.observedLive
        ? withoutObservedUnrestored(tracker.unrestored, read.observedLive)
        : tracker.unrestored
      const cookies = withUnrestoredCookies(read.cookies, nextUnrestored)
      const saved = groupByScope(cookies, cdpCookieScopeKey)
      if ((forced && tracker.savedFile === 'stale') || !sameSavedCookies(tracker.saved, saved)) {
        await writeTrackedSnapshot(tracker, cookies)
      }
      tracker.unrestored = nextUnrestored
      tracker.fullRead = false
      tracker.captureFailures = 0
      tracker.changedScopes = changedDuringSave
    }
  } catch (error) {
    tracker.captureFailures += 1
    console.warn('[browser-session-cookies] Save failed:', error)
  } finally {
    tracker.changedDuringSave = null
  }
  if (quitting || trackers.get(tracker.filePath) !== tracker) {
    return
  }
  if (changedDuringSave.size > 0) {
    tracker.captureFailures = 0
    scheduleSave(tracker)
    return
  }
  const needsRetry =
    tracker.fullRead || (tracker.savedFile !== 'stale' && tracker.changedScopes.size > 0)
  if (needsRetry && tracker.captureFailures <= MAX_CAPTURE_RETRIES) {
    scheduleSave(tracker)
  }
}

/** Sites that rotate a session cookie's value need no CDP read; anything else does, a few at a time. */
async function readSessionCookies(
  tracker: SessionCookieTracker
): Promise<SessionCookieRead | null> {
  const updated = await withCookieMutationLock(tracker.target, async () =>
    quitting || trackers.get(tracker.filePath) !== tracker
      ? null
      : savedCookiesAfterChanges(
          tracker.saved,
          tracker.changedScopes,
          await tracker.target.cookies.get({}),
          { unrestored: tracker.unrestored }
        )
  )
  if (!updated || (updated.certain && !tracker.fullRead)) {
    return updated ? { cookies: updated.cookies } : null
  }
  const release = await helperTargetSlots.acquire(SAVE_PRIORITY)
  try {
    return await withCookieMutationLock(tracker.target, async () => {
      if (quitting || trackers.get(tracker.filePath) !== tracker) {
        return null
      }
      const store = openCookieClearStore(tracker.target)
      try {
        const live = await store.readAllCdpCookies()
        return { cookies: live.filter((cookie) => cookie.session === true), observedLive: live }
      } finally {
        store.dispose()
      }
    })
  } finally {
    release()
  }
}

async function flushTrackerOnQuit(tracker: SessionCookieTracker): Promise<void> {
  const unchanged = tracker.changedScopes.size === 0 && tracker.savedFile === 'same'
  if (unchanged || tracker.reading || tracker.savedFile === 'unread') {
    return
  }
  const live = tracker.saved.size === 0 ? [] : await tracker.target.cookies.get({})
  const projected = savedCookiesAfterChanges(tracker.saved, tracker.changedScopes, live, {
    preserveUncertain: true,
    unrestored: tracker.unrestored
  }).cookies
  const cookies = withUnrestoredCookies(projected, tracker.unrestored, {
    liveAll: live,
    saved: tracker.saved
  })
  const current = trackers.get(tracker.filePath) === tracker
  if (current && (cookies.length === 0 || canSealSessionCookies())) {
    await writeTrackedSnapshot(tracker, cookies)
  }
}

/**
 * Final save on quit, without a CDP target (not safe this late). Reserves each active jar's write
 * synchronously at the cutoff without waiting on unrelated jars' pending retirement unlinks.
 */
export async function flushBrowserSessionCookiesOnQuit(): Promise<void> {
  quitting = true
  const removals = pendingSnapshotRemovals()
  const flushes = [...trackers.values()].map((tracker) => {
    cancelPendingSave(tracker)
    return queueSnapshotWrite(tracker, () => flushTrackerOnQuit(tracker)).catch((error: unknown) =>
      console.warn('[browser-session-cookies] Final save failed:', error)
    )
  })
  await Promise.all([...removals, ...flushes])
}
