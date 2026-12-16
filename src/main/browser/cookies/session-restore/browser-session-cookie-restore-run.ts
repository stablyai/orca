import { dismissRouteCookieNotices } from '../client-route/browser-route-cookie-notices'
import { randomUUID } from 'node:crypto'
import type { Session } from 'electron'
import { cdpCookieScopeKey } from '../browser-cookie-clear-store'
import {
  isCookiePartitionClearing,
  readCookieImportPartitionGeneration
} from '../refresh/browser-cookie-import-record'
import {
  getBrowserCookieShutdownSignal,
  isBrowserCookieShuttingDown
} from './browser-cookie-shutdown-signal'
import { groupByScope } from './browser-session-cookie-scopes'
import { readSessionCookieSnapshotOutcome } from './browser-session-cookie-snapshot-file'
import {
  admittedSessionCookieTracker,
  type SessionCookieTracker
} from './browser-session-cookie-tracker'
import {
  restoreLeftoverCookies,
  restoreUnpartitionedCookies
} from './browser-session-cookie-unpartitioned-restore'

export type PreparedRestoreTarget = {
  label: string
  filePath: string
  partition: string
  target: Session
  tracker: SessionCookieTracker
  retryMissingOnly: boolean
  restoreGeneration: number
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
      const { label, filePath, partition, target, tracker, retryMissingOnly, restoreGeneration } =
        entry
      const canContinue = (): boolean =>
        deps.isCurrentTracker(tracker) &&
        !isCookiePartitionClearing(partition) &&
        readCookieImportPartitionGeneration(partition) === restoreGeneration
      if (tracker.recovery) {
        dismissRouteCookieNotices(partition)
        tracker.recovery = undefined
      }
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
            if (outcome.reason === 'invalid_rows' && canContinue()) {
              tracker.recovery = {
                id: randomUUID(),
                generation: restoreGeneration,
                outcome: 'invalid_rows'
              }
            }
            tracker.changedScopes.clear()
            tracker.pendingOverwrite = null
            console.warn(
              '[browser-session-cookies] Preserving unread snapshot for',
              label,
              outcome.reason
            )
            return
          }
          tracker.saved = groupByScope(outcome.snapshot.cookies, cdpCookieScopeKey)
          tracker.alternates = outcome.snapshot.alternates
          tracker.source = outcome.source ?? null
          tracker.savedFile = 'same'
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
          tracker.unrestored.clear()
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
            // Give a transient refusal one retry before offering a destructive reset.
            if (retryMissingOnly && tracker.unrestored.size > 0) {
              tracker.recovery = {
                id: randomUUID(),
                generation: restoreGeneration,
                outcome: 'incomplete'
              }
            }
          }
        } finally {
          release()
        }
      } finally {
        // A clear can interrupt restore. Keep the snapshot retryable until the live wipe commits.
        if (isCookiePartitionClearing(partition)) {
          tracker.unrestored = new Map(tracker.saved)
        }
        tracker.restoreAborted = isBrowserCookieShuttingDown()
        tracker.reading = false
        if (
          canContinue() &&
          (tracker.changedScopes.size > 0 || tracker.source?.rows.includes(null))
        ) {
          deps.scheduleSave(tracker)
        }
      }
    })
  )
}
