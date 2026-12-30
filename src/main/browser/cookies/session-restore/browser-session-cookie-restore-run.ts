import type { Session } from 'electron'
import { cdpCookieScopeKey } from '../browser-cookie-clear-store'
import {
  getBrowserCookieShutdownSignal,
  isBrowserCookieShuttingDown
} from './browser-cookie-shutdown-signal'
import { exactCookieIdentity, groupByScope } from './browser-session-cookie-scopes'
import { readSessionCookieSnapshotOutcome } from './browser-session-cookie-snapshot-file'
import {
  admittedSessionCookieTracker,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'
import {
  restoreLeftoverCookies,
  restoreUnpartitionedCookies
} from './browser-session-cookie-unpartitioned-restore'

type PreparedRestoreTarget = {
  label: string
  filePath: string
  target: Session
  tracker: SessionCookieTracker
  retryMissingOnly: boolean
  priorRemoval: Promise<void> | undefined
}

export async function runRestoreSnapshotTargets(
  prepared: readonly PreparedRestoreTarget[],
  deps: {
    isCurrentTracker: (tracker: SessionCookieTracker) => boolean
    acquireRestoreSlot: () => Promise<(() => void) | null>
    scheduleSave: (tracker: SessionCookieTracker) => void
  }
): Promise<void> {
  await Promise.all(
    prepared.map(async (entry) => {
      const { label, filePath, target, tracker, retryMissingOnly } = entry
      const canContinue = (): boolean => deps.isCurrentTracker(tracker)
      try {
        if (!retryMissingOnly) {
          await entry.priorRemoval
          const outcome = await readSessionCookieSnapshotOutcome(filePath)
          if (admittedSessionCookieTracker(target) !== tracker) {
            return
          }
          if (!outcome.ok) {
            tracker.savedFile = 'unread'
            tracker.unreadReason = outcome.reason
            tracker.changedScopes.clear()
            tracker.pendingOverwrite = null
            console.warn(
              '[browser-session-cookies] Preserving unread snapshot for',
              label,
              outcome.reason
            )
            return
          }
          // Why drop the rest: a new sign-in in that scope would be saved under a partition nothing can restore.
          const restorable = outcome.snapshot.cookies.filter(
            (cookie) => exactCookieIdentity(cookie) !== null
          )
          tracker.saved = groupByScope(restorable, cdpCookieScopeKey)
          tracker.alternates = outcome.snapshot.alternates
          tracker.savedFile =
            restorable.length === outcome.snapshot.cookies.length ? 'same' : 'stale'
          tracker.unreadReason = null
        }
        const saved = [...(retryMissingOnly ? tracker.unrestored : tracker.saved).values()].flat()
        if (!canContinue() || !saved.length) {
          return
        }
        let leftovers = saved
        try {
          const native = await restoreUnpartitionedCookies(target, saved, { canContinue })
          if (native.aborted) {
            return
          }
          leftovers = native.leftovers
        } catch (error) {
          console.warn('[browser-session-cookies] Restore failed for', label, error)
        }
        if (!canContinue()) {
          return
        }
        if (!leftovers.length) {
          tracker.unrestored = new Map()
          return
        }
        const release = await deps.acquireRestoreSlot()
        if (!release) {
          return
        }
        try {
          if (!canContinue()) {
            return
          }
          const missing = await restoreLeftoverCookies(
            target,
            leftovers,
            label,
            getBrowserCookieShutdownSignal(),
            canContinue
          )
          if (canContinue()) {
            tracker.unrestored = groupByScope(missing, cdpCookieScopeKey)
          }
        } finally {
          release()
        }
      } finally {
        tracker.restoreAborted = isBrowserCookieShuttingDown()
        tracker.reading = false
        if (canContinue() && tracker.changedScopes.size > 0) {
          deps.scheduleSave(tracker)
        }
      }
    })
  )
}
