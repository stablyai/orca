/**
 * Electron never writes session cookies (no expiry) to a partition's cookie database, so sites
 * that sign in with one sign out on every restart. Chrome keeps them when it restores the last
 * session, and Orca always restores its tabs, so Orca saves them itself and puts them back.
 */
import { session, type Session } from 'electron'
import type { BrowserSessionProfile } from '../../../../shared/browser/workspaces/browser-workspace-types'
import type { CdpCookie } from '../browser-cdp-cookie'
import { cdpCookieScopeKey } from '../browser-cookie-clear-store'
import { drainActiveNativeRestoreWrites } from './browser-session-cookie-unpartitioned-restore'
import { runRestoreSnapshotTargets } from './browser-session-cookie-restore-run'
import { PrioritySemaphore } from '../../../../shared/concurrency/priority-semaphore'
import {
  groupByScope,
  sameSavedCookies,
  savedCookiesAfterChanges,
  withoutObservedUnrestored,
  withUnrestoredCookies,
  type ScopeChange
} from './browser-session-cookie-scopes'
import { readTrackedSessionCookies } from './browser-session-cookie-read'
import {
  beginBrowserCookieShutdown,
  getBrowserCookieShutdownSignal,
  isBrowserCookieShuttingDown
} from './browser-cookie-shutdown-signal'
import {
  canSealSessionCookies,
  snapshotPath,
  writeSessionCookieSnapshot
} from './browser-session-cookie-snapshot-file'
import {
  cancelPendingSave,
  commitPendingOverwrite,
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

const acquireHelperSlot = (priority: number): Promise<(() => void) | null> =>
  helperTargetSlots.acquire(priority, getBrowserCookieShutdownSignal()).catch(() => null)
const isCurrentTracker = (tracker: SessionCookieTracker): boolean =>
  !isBrowserCookieShuttingDown() && trackers.get(tracker.filePath) === tracker

type SnapshotTarget = { label: string; filePath: string; partition: string }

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
  if (isBrowserCookieShuttingDown()) {
    return
  }
  // A failed clear owns the only safe image. Finish its rewrite before installing a new restore wait.
  for (const { filePath } of targets) {
    const tracker = trackers.get(filePath)
    if (tracker?.savedFile === 'stale') {
      await queueSnapshotWrite(tracker, async () => {
        if (!isCurrentTracker(tracker)) {
          throw new Error('browser_session_cookie_tracker_retired')
        }
        if (tracker.savedFile === 'stale') {
          await writeTrackedSnapshot(tracker, [...tracker.saved.values()].flat())
        }
      })
    }
  }
  const prepared = targets.map((snapshotTarget) => {
    const target = session.fromPartition(snapshotTarget.partition)
    const existing = trackers.get(snapshotTarget.filePath)
    // Retry only missing exact identities when a prior restore already loaded the snapshot cleanly.
    const retryMissingOnly =
      existing !== undefined &&
      existing.target === target &&
      existing.savedFile !== 'unread' &&
      !existing.reading &&
      existing.unrestored.size > 0
    // Why before the read: a restored tab's cookie change during a slow read must still be seen.
    const tracker = track(snapshotTarget.filePath, target)
    tracker.reading = true
    tracker.restoreAborted = false
    return {
      ...snapshotTarget,
      target,
      tracker,
      retryMissingOnly,
      priorRemoval: pendingSnapshotRemoval(snapshotTarget.filePath)
    }
  })
  const run = runRestoreSnapshotTargets(prepared, {
    isCurrentTracker,
    acquireRestoreSlot: () => acquireHelperSlot(RESTORE_PRIORITY),
    scheduleSave
  })
  const restored = run.catch(() => {})
  for (const { tracker } of prepared) {
    tracker.restored = restored
  }
  await run
}

/** Writes the file, then records what it holds: a failed write must leave the next save something to write. */
export async function writeTrackedSnapshot(
  tracker: SessionCookieTracker,
  cookies: CdpCookie[],
  alternates: readonly string[] = tracker.alternates
): Promise<void> {
  await writeSessionCookieSnapshot(tracker.filePath, cookies, alternates)
  tracker.saved = groupByScope(cookies, cdpCookieScopeKey)
  tracker.alternates = [...alternates]
  tracker.savedFile = 'same'
  tracker.unreadReason = null
}

/** For a profile created after launch: nothing to restore yet. */
export function trackBrowserSessionCookies(profile: BrowserSessionProfile): void {
  track(snapshotPath(profile.id), session.fromPartition(profile.partition))
}

function track(filePath: string, target: Session): SessionCookieTracker {
  return createSessionCookieTracker(filePath, target, isBrowserCookieShuttingDown, scheduleSave)
}

export function scheduleSave(tracker: SessionCookieTracker): void {
  // An unread file is left as it is, so nothing would be saved over it; quit takes the last write.
  const fenced = isBrowserCookieShuttingDown() || tracker.reading || tracker.savedFile === 'unread'
  if (!tracker.timer && !tracker.changedDuringSave && !fenced) {
    tracker.timer = setTimeout(
      () => void queueSnapshotWrite(tracker, () => saveSessionCookies(tracker)),
      SAVE_DELAY_MS
    )
  }
}

export async function saveSessionCookies(
  tracker: SessionCookieTracker,
  mode: 'scheduled' | 'durable' = 'scheduled'
): Promise<'seal-unavailable' | void> {
  tracker.timer = null
  tracker.fullRead ||= mode === 'durable'
  if (tracker.savedFile === 'unread' || tracker.reading) {
    return
  }
  // A failed clear's rewrite gets this one retry; after it, only a real change is written.
  const rewrite = tracker.savedFile === 'stale' && !tracker.rewriteRetried
  tracker.rewriteRetried ||= rewrite
  // A failed clear that kept nothing removes the file first: neither sealing nor a read of the
  // jar (which may fail) can hold that up. Capturing newer cookies is a separate step.
  const current = isCurrentTracker(tracker)
  let forced = rewrite
  if (rewrite && tracker.saved.size === 0 && current) {
    // This is its one removal attempt. If it fails, a newer cookie read below may still replace
    // the file (a sealed write replaces it whole); an empty read leaves it to quit.
    forced = false
    await writeTrackedSnapshot(tracker, []).catch((error: unknown) =>
      console.warn('[browser-session-cookies] Save failed:', error)
    )
  }
  // Quit or a retirement may have started during that removal: neither may wait on the lock below.
  if (!isCurrentTracker(tracker)) {
    return
  }
  const changedDuringSave = new Map<string, ScopeChange>()
  tracker.changedDuringSave = changedDuringSave
  try {
    // Durable saves must check whether the jar actually has anything to seal.
    if (mode === 'scheduled' && !(await canSealSessionCookies(SAVE_DELAY_MS))) {
      tracker.captureFailures += 1
      return
    }
    const read = await readTrackedSessionCookies({
      tracker,
      isCurrent: () => isCurrentTracker(tracker),
      acquireSlot: () => acquireHelperSlot(SAVE_PRIORITY),
      quitSignal: getBrowserCookieShutdownSignal()
    })
    // After quit or deletion the file belongs to the quit prune or is gone.
    if (read && isCurrentTracker(tracker)) {
      const { unrestored } = tracker
      const nextUnrestored = read.observedLive
        ? withoutObservedUnrestored(unrestored, read.observedLive)
        : unrestored
      const cookies = withUnrestoredCookies(read.cookies, nextUnrestored)
      const saved = groupByScope(cookies, cdpCookieScopeKey)
      // Sites often re-set a session cookie to the value it already had; skip the sealed write.
      if ((forced && tracker.savedFile === 'stale') || !sameSavedCookies(tracker.saved, saved)) {
        if (cookies.length > 0 && !(await canSealSessionCookies())) {
          tracker.captureFailures += 1
          return 'seal-unavailable'
        }
        if (!isCurrentTracker(tracker)) {
          return
        }
        await writeTrackedSnapshot(tracker, cookies)
      }
      // A retry replaces this map even when it restores everything. Never undo it after a slow write.
      if (tracker.unrestored === unrestored) {
        tracker.unrestored = nextUnrestored
      }
      // Overwrites seen before the read settled stay here too (fail-closed if quit runs next).
      tracker.fullRead = false
      tracker.captureFailures = 0
      tracker.changedScopes = changedDuringSave
    }
  } catch (error) {
    tracker.captureFailures += 1
    console.warn('[browser-session-cookies] Save failed:', error)
  } finally {
    tracker.changedDuringSave = null
    scheduleNextSave(tracker, changedDuringSave)
  }
}

function scheduleNextSave(
  tracker: SessionCookieTracker,
  changedDuringSave: Map<string, ScopeChange>
): void {
  // A deleted profile's or a quitting app's leftover changes must not reopen a CDP target every 30 s.
  if (!isCurrentTracker(tracker)) {
    return
  }
  // A change seen during this save gets its own. A capture that failed retries a few times; a
  // rewrite that failed again waits for a newer change or quit.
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

async function flushTrackerOnQuit(tracker: SessionCookieTracker): Promise<void> {
  commitPendingOverwrite(tracker)
  // A file still being read, or that could not be read, is left as it is: this keeps only
  // saved scopes, so it would replace that file with nothing. A failed clear gets a last try.
  const unchanged = tracker.changedScopes.size === 0 && tracker.savedFile === 'same'
  if (unchanged || tracker.reading || tracker.restoreAborted || tracker.savedFile === 'unread') {
    tracker.quitFlushed = true
    return
  }
  // Nothing saved means nothing to keep: a failed clear's removal needs no live read.
  const live = tracker.saved.size === 0 ? [] : await tracker.target.cookies.get({})
  // Include any in-flight overwrite observed before the live read settled, then stop recording.
  commitPendingOverwrite(tracker)
  tracker.quitFlushed = true
  const projected = savedCookiesAfterChanges(tracker.saved, tracker.changedScopes, live, {
    preserveUncertain: true,
    unrestored: tracker.unrestored
  }).cookies
  const cookies = withUnrestoredCookies(projected, tracker.unrestored, {
    liveAll: live,
    saved: tracker.saved
  })
  // Checked after the read: a jar retired meanwhile has its file gone or going.
  if (
    (cookies.length > 0 || tracker.saved.size > 0 || tracker.savedFile !== 'same') &&
    (cookies.length === 0 || (await canSealSessionCookies())) &&
    trackers.get(tracker.filePath) === tracker
  ) {
    // Tracked, so a clear queued after quit edits what quit wrote, not what it replaced.
    await writeTrackedSnapshot(tracker, cookies)
  }
}

/**
 * Final save on quit, without a CDP target (not safe this late). Unchanged scopes keep what was
 * saved. A changed scope keeps its one cookie with the live value when only that cookie was set
 * again; other restored scopes that only saw session inserts/overwrites keep only saved rows whose
 * value and protections were never overwritten and still appear unambiguously live; anything else
 * is dropped, so sign-outs, rotations, and twin swaps stick. Each jar's write is queued at the
 * cutoff, so it lands after any clear or save already writing, and a retirement still removing
 * another jar's file holds none up.
 */
export async function flushBrowserSessionCookiesOnQuit(): Promise<void> {
  beginBrowserCookieShutdown()
  const removals = pendingSnapshotRemovals()
  const flushes = [...trackers.values()].map((tracker) => {
    cancelPendingSave(tracker)
    return queueSnapshotWrite(tracker, () => flushTrackerOnQuit(tracker)).catch((error: unknown) =>
      console.warn('[browser-session-cookies] Final save failed:', error)
    )
  })
  await Promise.all([drainActiveNativeRestoreWrites(), ...removals, ...flushes])
}
