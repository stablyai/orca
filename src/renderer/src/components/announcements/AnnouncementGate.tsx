import { Suspense, useEffect, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import {
  getWindowParkVisible,
  subscribeWindowParkVisibility
} from '@/lib/window-activity/window-park-visibility'
import {
  isPresenceConfirmed,
  subscribeAutoAckPresenceSignals
} from '@/attention/agent-auto-ack-presence'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  allowsCloudAnnouncements,
  isAnnouncementForMember
} from '#shared/announcements/announcement-policy'
import type { RemoteAnnouncement } from '#shared/announcements/remote-announcement'

const AnnouncementHost = lazy(() => import('./AnnouncementHosts'))
const REFRESH_MS = 30 * 60_000
/** Waits after failures in a row. Past the last, something most likely blocks the feed, so it stops until Orca restarts. */
const RETRY_MS = [5, 10, 20, 40, 80].map((minutes) => minutes * 60_000)

export function AnnouncementGate({ joinedAt }: { joinedAt: number }): React.JSX.Element | null {
  const profileId = useAppStoreKey('orcaProfileAuthStatus', (auth) => {
    if (!auth || auth.managedGate?.blocked) {
      return null
    }
    if (
      auth.cloud &&
      (auth.state !== 'connected' || !allowsCloudAnnouncements(auth.capabilities))
    ) {
      return null
    }
    return auth.activeProfileId
  })
  return profileId && window.api?.announcements ? (
    <Feed key={profileId + joinedAt} joinedAt={joinedAt} />
  ) : null
}

function Feed({ joinedAt }: { joinedAt: number }): React.JSX.Element | null {
  const [published, setPublished] = useState<RemoteAnnouncement[] | null>(null)
  useEffect(() => {
    let stopped = false
    let failures = 0
    let dueAt = Date.now() + 15_000
    let timer: number | undefined
    let stopWaiting: (() => void) | undefined

    function schedule(resuming = false): void {
      window.clearTimeout(timer)
      stopWaiting?.()
      stopWaiting = undefined
      if (!getWindowParkVisible() || !Number.isFinite(dueAt)) {
        return
      }
      const delay = dueAt - Date.now()
      if (delay > 0) {
        timer = window.setTimeout(() => schedule(), delay)
      } else if (resuming || isPresenceConfirmed()) {
        void refresh()
      } else {
        // An idle window needs no more wakeups until somebody returns.
        const resume = (): void => schedule(true)
        stopWaiting = subscribeAutoAckPresenceSignals(resume, resume)
      }
    }

    async function refresh(): Promise<void> {
      dueAt = Infinity
      const entries = await window.api.announcements.list().catch(() => 'retry' as const)
      if (stopped) {
        return
      }
      if (entries === null || entries === 'retry') {
        dueAt = Date.now() + (RETRY_MS[failures] ?? Infinity)
        failures += 1
        schedule()
        if (entries === null) {
          setPublished(null)
        }
        return
      }
      failures = 0
      const now = Date.now()
      dueAt = now + REFRESH_MS
      schedule()
      const feed = entries.filter(
        (entry) =>
          isAnnouncementForMember(entry, joinedAt) &&
          (!entry.endsAt || Date.parse(entry.endsAt) > now)
      )
      setPublished(feed.length ? feed : null)
    }
    const unsubscribe = subscribeWindowParkVisibility(() => schedule(true))
    schedule()
    return () => {
      stopped = true
      unsubscribe()
      stopWaiting?.()
      window.clearTimeout(timer)
    }
  }, [joinedAt])
  return published ? (
    <Suspense fallback={null}>
      <AnnouncementHost published={published} />
    </Suspense>
  ) : null
}
