import { useEffect, useRef, useState, type RefObject } from 'react'
import { useAppStore } from '@/store/index'
import { ENTRY_REFRESH_GRACE_MS } from './checks-entry-refresh'
import {
  REVIEW_REFRESH_COOLDOWN_MS,
  subscribePRAutoRefreshCadence,
  type PRAutoRefreshCadence
} from '../../../../../../shared/source-control/hosted-review/review-refresh-policy'
import { installWindowVisibilityTimeoutPoller } from '@/lib/window-activity/window-visibility-timeout-poller'
import { getPRRefreshOwnerRuntimeEnvironmentId } from '@/store/github/repositories/repository-routing'
import { hostPRAutoRefreshCadence } from '@/store/github/refresh/remote-host-pr-auto-refresh-cadence'
import type { ChecksDetailPollingPolicy } from '../../../../../../shared/github/checks/checks-detail-polling-policy'
import type { ChecksPanelPollingInput, ChecksPanelPollingState } from './use-checks-panel-polling'
import { runWithFinally } from '@/lib/run-with-finally'
import { isBridgeReviewRepo } from '@/store/slices/hosted-review/refresh/bridge-review-blur-pause'

function readCachedChecks(cacheKey: string) {
  return useAppStore.getState().checksCache[cacheKey]?.data ?? null
}

function readCachedChecksFetchedAt(cacheKey: string) {
  return useAppStore.getState().checksCache[cacheKey]?.fetchedAt
}

export function useChecksDetailTimer({
  model,
  modelRef,
  policyRef,
  requestIdentity,
  fetchChecks,
  fetchGitLabDetails
}: {
  model: ChecksPanelPollingInput
  modelRef: RefObject<ChecksPanelPollingInput>
  policyRef: RefObject<ChecksDetailPollingPolicy>
  requestIdentity: string
  fetchChecks: ChecksPanelPollingState['fetchChecks']
  fetchGitLabDetails: ChecksPanelPollingState['fetchGitLabDetails']
}): void {
  const {
    activeGitLabReview,
    checksCacheKey,
    pr,
    prNumber,
    isPanelVisible,
    setChecks,
    setChecksLoading,
    setComments,
    setCommentsLoading,
    pollIntervalRef,
    prevChecksRef
  } = model
  const isGitLabReview = activeGitLabReview !== null
  // A new identity always schedules this timer's wake read, which settles what it resets. GitHub
  // comments have their own read (review data), so only a GitLab read owns comments here.
  const [readIdentity, setReadIdentity] = useState<string | null>(null)
  if (readIdentity !== requestIdentity) {
    const initialMount = readIdentity === null
    setReadIdentity(requestIdentity)
    const seededChecks = !isGitLabReview && checksCacheKey ? readCachedChecks(checksCacheKey) : null
    if (!initialMount || seededChecks !== null) {
      setChecks(seededChecks)
    }
    if (!initialMount) {
      setChecksLoading(false)
      if (isGitLabReview) {
        setComments(undefined)
        setCommentsLoading(false)
      }
    }
  }
  const refreshRef = useRef<(() => void) | null>(null)
  const forceNextFetchRef = useRef(false)
  const lastIdentityRef = useRef<string | null>(null)
  const lastAttemptAtRef = useRef(-Infinity)
  const nextAttemptAtRef = useRef(-Infinity)
  const inFlightRef = useRef<{ identity: string; token: symbol; background: boolean } | null>(null)
  // The first read after the panel opens (or its review changes) is the user looking; later polls are background (E9).
  const wakeNextReadRef = useRef(true)
  useEffect(() => {
    if (lastIdentityRef.current !== requestIdentity) {
      lastIdentityRef.current = requestIdentity
      lastAttemptAtRef.current = -Infinity
      nextAttemptAtRef.current = -Infinity
      forceNextFetchRef.current = false
      wakeNextReadRef.current = true
      policyRef.current.reset()
      pollIntervalRef.current = 60_000
      prevChecksRef.current = ''
    }
    if (!isPanelVisible || (!isGitLabReview && !prNumber)) {
      wakeNextReadRef.current = true
      return
    }
    const ownerCadence = (): PRAutoRefreshCadence => {
      const current = modelRef.current
      // The host that reads these checks owns the cadence: a paired host's setting, else this app's.
      return hostPRAutoRefreshCadence(
        getPRRefreshOwnerRuntimeEnvironmentId({
          cacheKey: current.prCacheKey ?? '',
          executionHostId: current.repo?.executionHostId ?? null
        })
      )
    }
    const policyDelay = (cadence: PRAutoRefreshCadence = ownerCadence()): number | null => {
      const current = modelRef.current
      return policyRef.current.delayMs(
        current.activeGitLabReview?.state ?? current.pr?.state,
        current.activeGitLabReview?.status ?? current.pr?.checksStatus,
        current.pollIntervalRef.current,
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
      pauseWhileBlurred: () => isBridgeReviewRepo(modelRef.current.repo),
      run: async ({ trigger }) => {
        if (inFlightRef.current?.identity === requestIdentity) {
          return
        }
        const now = Date.now()
        const nextAttemptAt = nextAttemptAtRef.current
        if (
          now - lastAttemptAtRef.current < REVIEW_REFRESH_COOLDOWN_MS ||
          (!(
            wakeNextReadRef.current ||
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
        const shown = wakeNextReadRef.current
        const currentChecksCacheKey = modelRef.current.checksCacheKey
        const currentChecksFetchedAt = currentChecksCacheKey
          ? readCachedChecksFetchedAt(currentChecksCacheKey)
          : modelRef.current.checksFetchedAt
        const checksEntryStale =
          !isGitLabReview &&
          (currentChecksFetchedAt === undefined ||
            currentChecksFetchedAt < now - ENTRY_REFRESH_GRACE_MS)
        const force =
          forceNextFetchRef.current ||
          trigger === 'visibility' ||
          (shown && (Number.isFinite(lastAttemptAtRef.current) || checksEntryStale))
        wakeNextReadRef.current = false
        lastAttemptAtRef.current = now
        nextAttemptAtRef.current = Infinity
        forceNextFetchRef.current = false
        // Only the timer's own tick is a background read the host may pace; the window coming
        // back, the panel opening and a changed aggregate state must read fresh.
        const background = trigger === 'timer' && !shown && !force
        inFlightRef.current = { identity: requestIdentity, token, background }
        await runWithFinally(
          () =>
            isGitLabReview
              ? fetchGitLabDetails(shown ? {} : { background: true })
              : fetchChecks({
                  force,
                  ...(shown ? { wakeWslDistro: true } : {}),
                  ...(background ? { background: true } : {})
                }),
          () => {
            if (inFlightRef.current?.token === token) {
              inFlightRef.current = null
              if (lastIdentityRef.current === requestIdentity) {
                if (!background && modelRef.current.isPanelVisible) {
                  wakeNextReadRef.current = false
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
        if (wakeNextReadRef.current || forceNextFetchRef.current) {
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
    const unsubscribeCadence = subscribePRAutoRefreshCadence(() => {
      if (inFlightRef.current?.identity === requestIdentity) {
        return
      }
      const delay = policyDelay()
      if (Number.isFinite(lastAttemptAtRef.current)) {
        nextAttemptAtRef.current = delay === null ? Infinity : lastAttemptAtRef.current + delay
      }
      cleanup.replan()
    })
    return () => {
      refreshRef.current = null
      unsubscribeCadence()
      cleanup()
    }
  }, [
    requestIdentity,
    modelRef,
    policyRef,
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
