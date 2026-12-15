import type { CdpCookie } from '../browser-cdp-cookie'
import { openCookieClearStore } from '../browser-cookie-clear-store'
import { withCookieMutationLock } from '../mutation/cookie-mutation-lock'
import { exactCookieIdentity, savedCookiesAfterChanges } from './browser-session-cookie-scopes'
import type { SessionCookieTracker } from './browser-session-cookie-tracker'

export type SessionCookieRead = { cookies: CdpCookie[]; observedLive?: CdpCookie[] }

/** Sites that rotate a session cookie's value need no CDP read; anything else does, a few at a time. */
export async function readTrackedSessionCookies(args: {
  tracker: SessionCookieTracker
  isCurrent: () => boolean
  acquireSlot: () => Promise<(() => void) | null>
  quitSignal: AbortSignal
}): Promise<SessionCookieRead | null> {
  const { tracker, isCurrent, acquireSlot, quitSignal } = args
  const updated = await withCookieMutationLock(tracker.target, async () =>
    // Quit or a retirement may have started meanwhile (a failed removal, the lock): its write
    // must not queue behind this read.
    !isCurrent()
      ? null
      : savedCookiesAfterChanges(
          tracker.saved,
          tracker.changedScopes,
          await tracker.target.cookies.get({}),
          { unrestored: tracker.unrestored }
        )
  )
  // After a clear of a file this launch couldn't read, changes went unrecorded: read it all.
  if (!updated || (updated.certain && !tracker.fullRead)) {
    return updated ? { cookies: updated.cookies } : null
  }
  if (!isCurrent()) {
    return null
  }
  // Why the slot before the lock: a queued save must not hold its profile's imports and clears.
  const release = await acquireSlot()
  if (!release) {
    return null
  }
  try {
    return await withCookieMutationLock(tracker.target, async () => {
      // A save still queued behind an import when quit starts must not open a CDP target.
      if (!isCurrent()) {
        return null
      }
      const store = openCookieClearStore(tracker.target)
      const onQuit = (): void => store.dispose()
      quitSignal.addEventListener('abort', onQuit, { once: true })
      try {
        const live = await store.readAllCdpCookies()
        if (!isCurrent()) {
          return null
        }
        // Why only those with an exact identity: no restore can write the others back.
        const cookies = live.filter(
          (cookie) => cookie.session === true && exactCookieIdentity(cookie) !== null
        )
        return { cookies, observedLive: live }
      } finally {
        quitSignal.removeEventListener('abort', onQuit)
        store.dispose()
      }
    })
  } finally {
    release()
  }
}
