import { savedCookiesAfterChanges, withUnrestoredCookies } from './browser-session-cookie-scopes'
import {
  commitPendingOverwrite,
  sessionCookieTrackers as trackers,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'
import type { CdpCookie } from '../browser-cdp-cookie'

export async function flushTrackerOnQuit(
  tracker: SessionCookieTracker,
  writeTrackedSnapshot: (tracker: SessionCookieTracker, cookies: CdpCookie[]) => Promise<boolean>
): Promise<void> {
  commitPendingOverwrite(tracker)
  // A file still being read, or that could not be read, is left as it is: this keeps only
  // saved scopes, so it would replace that file with nothing. A failed clear gets a last try.
  const unchanged =
    tracker.changedScopes.size === 0 &&
    tracker.savedFile === 'same' &&
    !tracker.source?.rows.includes(null)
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
  const current = trackers.get(tracker.filePath) === tracker
  if (current && (cookies.length > 0 || tracker.saved.size > 0 || tracker.savedFile !== 'same')) {
    // Tracked, so a clear queued after quit edits what quit wrote, not what it replaced.
    await writeTrackedSnapshot(tracker, cookies)
  }
}
