import { session } from 'electron'
import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  flushBrowserSessionCookiesOnQuit,
  saveSessionCookies
} from './browser-session-cookie-restore'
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
