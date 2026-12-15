import { session } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  flushBrowserSessionCookiesOnQuit,
  saveSessionCookies
} from './browser-session-cookie-restore'
import { canSealSessionCookies } from './browser-session-cookie-snapshot-file'
import { isBrowserCookieShuttingDown } from './browser-cookie-shutdown-signal'
import {
  admittedSessionCookieTracker,
  cancelPendingSave,
  queueSnapshotWrite
} from './browser-session-cookie-tracker'

// Exits that skip will-quit have no quit teardown deadline to bound the final save.
const EXIT_FLUSH_DEADLINE_MS = 5_000

/**
 * Saves a jar right after an import wrote to it, reading all of it: quit keeps only scopes already
 * saved, so imported cookies would otherwise be lost to a quit before the next 30 s save.
 */
export async function saveSessionCookiesAfterImport(partition: string): Promise<void> {
  const tracker = admittedSessionCookieTracker(session.fromPartition(partition))
  if (!tracker) {
    return
  }
  // Once quit starts, the save returns without reading and quit's own save follows in this queue.
  await queueSnapshotWrite(tracker, async () => {
    await tracker.restored
    cancelPendingSave(tracker)
    // Set here, not before queueing: a save already running clears it when it finishes.
    tracker.fullRead = true
    await saveSessionCookies(tracker)
  }).catch((error: unknown) => console.warn('[browser-session-cookies] Save failed:', error))
}

export type SessionCookieRestoreOutcome = 'complete' | 'unread' | 'aborted'

/** Inspects a partition's settled launch restore outcome without throwing on unread snapshots. */
export function readSessionCookieRestoreOutcome(partition: string): SessionCookieRestoreOutcome {
  if (isBrowserCookieShuttingDown()) {
    return 'aborted'
  }
  const tracker = admittedSessionCookieTracker(session.fromPartition(partition))
  if (!tracker) {
    return 'complete'
  }
  if (tracker.restoreAborted) {
    return 'aborted'
  }
  if (tracker.savedFile === 'unread') {
    return 'unread'
  }
  return 'complete'
}

/** Throws unless the partition's session-cookie tracker is admitted and its launch restore succeeded. */
export async function assertSessionCookieRestoreCompleteOrThrow(
  partition: string,
  options: { requireAllRestored?: boolean } = {}
): Promise<void> {
  if (isBrowserCookieShuttingDown()) {
    throw new Error('browser_session_cookie_restore_incomplete')
  }
  const target = session.fromPartition(partition)
  const tracker = admittedSessionCookieTracker(target)
  if (!tracker) {
    throw new Error('browser_session_cookie_tracker_unavailable')
  }
  await tracker.restored
  if (admittedSessionCookieTracker(target) !== tracker) {
    throw new Error('browser_session_cookie_tracker_retired')
  }
  if (
    isBrowserCookieShuttingDown() ||
    tracker.restoreAborted ||
    tracker.reading ||
    tracker.savedFile === 'unread'
  ) {
    throw new Error('browser_session_cookie_restore_incomplete')
  }
  if (options.requireAllRestored && tracker.unrestored.size > 0) {
    throw new Error('browser_session_cookie_restore_incomplete')
  }
}

/** Saves session cookies and throws unless the sealed snapshot was durably written to disk. */
export async function saveSessionCookiesDurablyOrThrow(partition: string): Promise<void> {
  if (isBrowserCookieShuttingDown()) {
    throw new Error('browser_session_cookie_save_failed')
  }
  const target = session.fromPartition(partition)
  const tracker = admittedSessionCookieTracker(target)
  if (!tracker) {
    throw new Error('browser_session_cookie_tracker_unavailable')
  }
  await queueSnapshotWrite(tracker, async () => {
    await tracker.restored
    if (admittedSessionCookieTracker(target) !== tracker) {
      throw new Error('browser_session_cookie_tracker_retired')
    }
    if (isBrowserCookieShuttingDown() || tracker.restoreAborted) {
      throw new Error('browser_session_cookie_save_failed')
    }
    if (tracker.savedFile === 'unread') {
      throw new Error('browser_session_cookie_snapshot_unread')
    }
    if (!canSealSessionCookies()) {
      throw new Error('browser_session_cookie_seal_unavailable')
    }
    const failuresBefore = tracker.captureFailures
    cancelPendingSave(tracker)
    tracker.fullRead = true
    await saveSessionCookies(tracker)
    if (
      admittedSessionCookieTracker(target) !== tracker ||
      tracker.fullRead ||
      tracker.savedFile !== 'same' ||
      tracker.captureFailures > failuresBefore
    ) {
      throw new Error('browser_session_cookie_save_failed')
    }
  })
}

/** For exits that skip will-quit (relaunch, GPU recovery, Windows logoff): the same final save, bounded. */
export function flushBrowserSessionCookiesBeforeExit(
  deadlineMs = EXIT_FLUSH_DEADLINE_MS
): Promise<void> {
  return withTimeout(
    flushBrowserSessionCookiesOnQuit().catch((error: unknown) =>
      console.warn('[browser-session-cookies] Final save failed:', error)
    ),
    deadlineMs,
    undefined
  )
}
