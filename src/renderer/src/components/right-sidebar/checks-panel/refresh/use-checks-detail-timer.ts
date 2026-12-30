import { useEffect, useRef, useState, type RefObject } from 'react'
import {
  REVIEW_REFRESH_COOLDOWN_MS,
  subscribePRAutoRefreshCadence,
  type PRAutoRefreshCadence
} from '../../../../../../shared/source-control/hosted-review/review-refresh-policy'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { getPRRefreshOwnerRuntimeEnvironmentId } from '@/store/github/repositories/repository-routing'
import { hostPRAutoRefreshCadence } from '@/store/github/refresh/remote-host-pr-auto-refresh-cadence'
import type { ChecksDetailPollingPolicy } from '../../../../../../shared/github/checks/checks-detail-polling-policy'
import type { ChecksPanelPollingGroups, ChecksPanelPollingState } from './use-checks-panel-polling'
import { runWithFinally } from '@/lib/run-with-finally'
import { isBridgeReviewRepo } from '@/store/slices/hosted-review/refresh/bridge-review-blur-pause'

export function useChecksDetailTimer({
  groups,
  groupsRef,
  policyRef,
  replanGitLabRef,
  requestIdentity,
  fetchChecks,
  fetchGitLabDetails
}: {
  groups: ChecksPanelPollingGroups
  groupsRef: RefObject<ChecksPanelPollingGroups>
  policyRef: RefObject<ChecksDetailPollingPolicy>
  replanGitLabRef: RefObject<(() => void) | null>
  requestIdentity: string
  fetchChecks: ChecksPanelPollingState['fetchChecks']
  fetchGitLabDetails: ChecksPanelPollingState['fetchGitLabDetails']
}): void {
  const { isPanelVisible } = groups.panel
  const { setChecks, setChecksLoading } = groups.checksRead
  const { setComments, setCommentsLoading } = groups.commentsRead
  const { pollIntervalRef, prevChecksRef } = groups.readTracking
  const { activeGitLabReview, pr, prNumber } = groups.review
  const isGitLabReview = activeGitLabReview !== null
  // A new identity always schedules this timer's wake read, which settles what it resets. GitHub
  // comments have their own read (review data), so only a GitLab read owns comments here.
  const [readIdentity, setReadIdentity] = useState(requestIdentity)
  if (readIdentity !== requestIdentity) {
    setReadIdentity(requestIdentity)
    setChecks(null)
    setChecksLoading(false)
    if (isGitLabReview) {
      setComments(undefined)
      setCommentsLoading(false)
    }
  }
  const refreshRef = useRef<(() => void) | null>(null)
  const forceNextFetchRef = useRef(false)
  const lastIdentityRef = useRef<string | null>(null)
  const lastAttemptAtRef = useRef(-Infinity)
  const nextAttemptAtRef = useRef(-Infinity)
  const inFlightRef = useRef<{ identity: string; token: symbol; background: boolean } | null>(null)
  // The first read after the panel opens (or its review changes) reads fresh; later polls may be paced.
  const firstReadRef = useRef(true)
  useEffect(() => {
    if (lastIdentityRef.current !== requestIdentity) {
      lastIdentityRef.current = requestIdentity
      // An invalidated GitLab poll cannot satisfy the first read after returning to its review.
      if (isGitLabReview && inFlightRef.current?.identity === requestIdentity) {
        inFlightRef.current = null
      }
      lastAttemptAtRef.current = -Infinity
      nextAttemptAtRef.current = -Infinity
      forceNextFetchRef.current = false
      firstReadRef.current = true
      policyRef.current.reset()
      pollIntervalRef.current = 60_000
      prevChecksRef.current = ''
    }
    if (!isPanelVisible || (!isGitLabReview && !prNumber)) {
      firstReadRef.current = true
      return
    }
    const ownerCadence = (): PRAutoRefreshCadence => {
      const current = groupsRef.current
      // The host that reads these checks owns the cadence: a paired host's setting, else this app's.
      return hostPRAutoRefreshCadence(
        getPRRefreshOwnerRuntimeEnvironmentId({
          cacheKey: current.review.prCacheKey ?? '',
          executionHostId: current.workspace.repo?.executionHostId ?? null
        })
      )
    }
    const policyDelay = (cadence: PRAutoRefreshCadence = ownerCadence()): number | null => {
      const current = groupsRef.current
      return policyRef.current.delayMs(
        current.review.activeGitLabReview?.state ?? current.review.pr?.state,
        current.review.activeGitLabReview?.status ?? current.review.pr?.checksStatus,
        current.readTracking.pollIntervalRef.current,
        cadence
      )
    }
    // Under a stretched or stopped cadence the window coming back still reads checks older than
    // Default's delay, never sooner: the cadence slows the timer, not the user's return. While
    // GitHub checks are running a return pulls the poll forward (past the cooldown): GitHub shows
    // a finish at once.
    const returnReadDue = (now: number): boolean => {
      if (!isGitLabReview && policyRef.current.checksRunning()) {
        return true
      }
      const defaultDelay = ownerCadence() === 'default' ? null : policyDelay('default')
      return defaultDelay !== null && now - lastAttemptAtRef.current >= defaultDelay
    }
    const stoppedByCadence = (): boolean =>
      ownerCadence() === 'off' && policyDelay('default') !== null
    const cleanup = installWindowVisibilityTimeoutPoller({
      pauseWhileBlurred: () => isBridgeReviewRepo(groupsRef.current.workspace.repo),
      run: async ({ trigger }) => {
        if (inFlightRef.current?.identity === requestIdentity) {
          return
        }
        const now = Date.now()
        const nextAttemptAt = nextAttemptAtRef.current
        if (
          now - lastAttemptAtRef.current < REVIEW_REFRESH_COOLDOWN_MS ||
          (!(
            firstReadRef.current ||
            forceNextFetchRef.current ||
            (trigger === 'visibility' && returnReadDue(now))
          ) &&
            (Number.isFinite(nextAttemptAt)
              ? now < nextAttemptAt
              : nextAttemptAt === Infinity &&
                !forceNextFetchRef.current &&
                (stoppedByCadence() || now - lastAttemptAtRef.current < 60_000)))
        ) {
          return
        }
        const token = Symbol()
        const shown = firstReadRef.current
        const force =
          forceNextFetchRef.current ||
          trigger === 'visibility' ||
          (shown && Number.isFinite(lastAttemptAtRef.current))
        firstReadRef.current = false
        lastAttemptAtRef.current = now
        nextAttemptAtRef.current = Infinity
        forceNextFetchRef.current = false
        // Only the timer's own tick is a background read the host may pace; the window coming
        // back, the panel opening and a changed aggregate state must read fresh.
        const background = trigger === 'timer' && !shown && !force
        inFlightRef.current = { identity: requestIdentity, token, background }
        await runWithFinally(
          () =>
            // No read of this timer is a user act, so none may start a stopped WSL distro.
            isGitLabReview
              ? fetchGitLabDetails({ background: true })
              : fetchChecks({ force, ...(background ? { background: true } : {}) }),
          () => {
            if (inFlightRef.current?.token === token) {
              inFlightRef.current = null
              if (lastIdentityRef.current === requestIdentity) {
                if (!background && groupsRef.current.panel.isPanelVisible) {
                  firstReadRef.current = false
                }
                const delay = policyDelay()
                nextAttemptAtRef.current = delay === null ? Infinity : Date.now() + delay
                refreshRef.current?.()
              }
            }
          }
        )
      },
      getDelayMs: () => {
        const delay = policyDelay()
        if (inFlightRef.current?.identity === requestIdentity) {
          return delay
        }
        if (firstReadRef.current || forceNextFetchRef.current) {
          return Math.max(0, lastAttemptAtRef.current + REVIEW_REFRESH_COOLDOWN_MS - Date.now())
        }
        if (delay === null) {
          return null
        }
        return Number.isFinite(nextAttemptAtRef.current)
          ? Math.max(0, nextAttemptAtRef.current - Date.now())
          : delay
      },
      // Returning to the window is a promised foreground read in every mode: when only the owning
      // host's cadence (not settled checks) stopped the timer, focus still reads once.
      refreshOnFocusWhileStopped: stoppedByCadence,
      replayVisibilityWhileInFlight: () => {
        const current = inFlightRef.current
        const qualified =
          current?.identity === requestIdentity && current.background && returnReadDue(Date.now())
        if (qualified) {
          forceNextFetchRef.current = true
        }
        return qualified
      }
    })
    refreshRef.current = cleanup.refresh
    // A cadence change (this app's or the owning host's) re-plans a mounted panel at once: a timer
    // stopped under "off" starts again, and one armed for Default is disarmed.
    const replan = (): void => {
      if (inFlightRef.current?.identity === requestIdentity) {
        return
      }
      const delay = policyDelay()
      if (Number.isFinite(lastAttemptAtRef.current)) {
        nextAttemptAtRef.current = delay === null ? Infinity : lastAttemptAtRef.current + delay
      }
      cleanup.replan()
    }
    const unsubscribeCadence = subscribePRAutoRefreshCadence(replan)
    if (isGitLabReview) {
      replanGitLabRef.current = () => {
        // A superseded poll must not move the manual result's deadline when it settles.
        inFlightRef.current = null
        firstReadRef.current = false
        forceNextFetchRef.current = false
        lastAttemptAtRef.current = Date.now()
        replan()
      }
    }
    return () => {
      refreshRef.current = null
      replanGitLabRef.current = null
      unsubscribeCadence()
      cleanup()
    }
  }, [
    requestIdentity,
    groupsRef,
    policyRef,
    replanGitLabRef,
    fetchChecks,
    fetchGitLabDetails,
    isPanelVisible,
    isGitLabReview,
    prNumber,
    pollIntervalRef,
    prevChecksRef
  ])

  const aggregatePending = (activeGitLabReview?.status ?? pr?.checksStatus) === 'pending'
  const reviewState = activeGitLabReview?.state ?? pr?.state
  const previousPendingRef = useRef(aggregatePending)
  useEffect(() => {
    if (previousPendingRef.current !== aggregatePending) {
      previousPendingRef.current = aggregatePending
      forceNextFetchRef.current = true
      if (aggregatePending) {
        policyRef.current.reset()
      }
      if (nextAttemptAtRef.current === Infinity) {
        nextAttemptAtRef.current = lastAttemptAtRef.current + REVIEW_REFRESH_COOLDOWN_MS
      }
      refreshRef.current?.()
    }
  }, [aggregatePending, reviewState, policyRef])
}
