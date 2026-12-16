import {
  isCookiePartitionClearing,
  readCookieImportPartitionGeneration
} from '../refresh/browser-cookie-import-record'
import { session } from 'electron'
import type { BrowserCookieImportFailure } from '../../../../shared/browser/cookies/browser-cookie-import-failure-copy'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  flushBrowserSessionCookiesOnQuit,
  saveSessionCookies
} from './browser-session-cookie-restore'
import type { SessionCookieSnapshotUnreadReason } from './browser-session-cookie-snapshot-file'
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
export async function saveSessionCookiesAfterImport(
  partition: string
): Promise<BrowserCookieImportFailure | null> {
  try {
    await saveSessionCookiesDurablyOrThrow(partition)
    return null
  } catch (error) {
    if (isBrowserCookieShuttingDown()) {
      return { ok: false, reason: 'Import was canceled.' }
    }
    console.warn('[browser-session-cookies] Save failed:', error)
    const keychainUnavailable =
      error instanceof Error && error.message === 'browser_session_cookie_seal_unavailable'
    return {
      ok: false,
      reason: keychainUnavailable
        ? 'Cookies were imported, but the system keychain was unavailable. Session cookies may be lost on restart.'
        : 'Cookies were imported, but Orca could not save the session cookies to disk. They may be lost on restart.'
    }
  }
}

export type SessionCookieRestoreOutcome = 'complete' | 'unread' | 'aborted' | 'incomplete'

export type SessionCookieRestoreDetail = {
  recoveryId?: string
  outcome: SessionCookieRestoreOutcome
  unreadReason: SessionCookieSnapshotUnreadReason | null
}

/** Inspects a partition's settled launch restore outcome and typed unread cause. */
export function readSessionCookieRestoreDetail(partition: string): SessionCookieRestoreDetail {
  if (isBrowserCookieShuttingDown()) {
    return { outcome: 'aborted', unreadReason: null }
  }
  const tracker = admittedSessionCookieTracker(session.fromPartition(partition))
  if (!tracker) {
    return { outcome: 'complete', unreadReason: null }
  }
  if (tracker.restoreAborted) {
    return { outcome: 'aborted', unreadReason: null }
  }
  const failure = tracker.recovery
  const current =
    failure &&
    !tracker.reading &&
    !isCookiePartitionClearing(partition) &&
    readCookieImportPartitionGeneration(partition) === failure.generation
  if (tracker.savedFile === 'unread') {
    const recoveryId =
      current && failure.outcome === 'invalid_rows' && tracker.unreadReason === 'invalid_rows'
        ? failure.id
        : undefined
    return { outcome: 'unread', unreadReason: tracker.unreadReason, recoveryId }
  }
  if (tracker.unrestored.size > 0) {
    const recoveryId =
      current && failure.outcome === 'incomplete' && tracker.savedFile === 'same'
        ? failure.id
        : undefined
    return { outcome: 'incomplete', unreadReason: null, recoveryId }
  }
  return { outcome: 'complete', unreadReason: null }
}

/** Inspects a partition's settled launch restore outcome without throwing on unread snapshots. */
export function readSessionCookieRestoreOutcome(partition: string): SessionCookieRestoreOutcome {
  return readSessionCookieRestoreDetail(partition).outcome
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
    const failuresBefore = tracker.captureFailures
    cancelPendingSave(tracker)
    if ((await saveSessionCookies(tracker, 'durable')) === 'seal-unavailable') {
      throw new Error('browser_session_cookie_seal_unavailable')
    }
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
