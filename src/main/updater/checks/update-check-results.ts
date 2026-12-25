import type { AvailableUpdate } from '../lifecycle/available-update'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_RETRY_INTERVAL_MS
} from '../lifecycle/updater-state'
import type { UpdateNudgeCampaign } from '../nudges/update-nudge-campaign'
import type { UpdateFeed } from '../releases/update-feed'
import { getDelayedUpdateWakeDelayMs } from '../releases/updater-release-delay'
import type { UpdateCheckRun } from './update-check-run'
import type { UpdateCheckSchedule } from './update-check-schedule'

/** Ends checks that electron-updater's own events did not: silent, stalled, held or cancelled ones. */
export class UpdateCheckResults {
  constructor(
    private readonly updater: {
      feed: UpdateFeed
      available: AvailableUpdate
      check: UpdateCheckRun
      status: UpdateStatusPublisher
      schedule: UpdateCheckSchedule
      nudges: UpdateNudgeCampaign
      reportCheckFailure: (message: string, userInitiated: boolean | undefined) => void
    }
  ) {}

  settleStalled(): void {
    const { check, status, schedule, reportCheckFailure } = this.updater
    const wasUserInitiated = check.settledUserInitiated
    if (status.current.state === 'checking') {
      check.finish()
      reportCheckFailure('Update check timed out. Try again in a few minutes.', wasUserInitiated)
      return
    }
    if (check.launchPending) {
      check.finish()
      schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
    }
  }

  /** electron-updater's promise resolved; settle the check unless an event does so first. */
  settleAfterGrace(attemptId: number): void {
    const { check } = this.updater
    check.attempts.settleAfterGrace(attemptId, () =>
      this.settleSilent(attemptId, check.settledUserInitiated)
    )
  }

  /** Settles a check the release feed resolved without launching electron-updater (update delay). */
  settleHeld(attemptId: number): void {
    const { check, status } = this.updater
    if (!check.attempts.isActive(attemptId)) {
      return
    }
    const userInitiated = check.settledUserInitiated
    check.finish()
    const preserveAvailableUpdate =
      status.current.state === 'available' ||
      status.current.state === 'downloading' ||
      status.current.state === 'downloaded'
    this.completeSilent(userInitiated, { preserveAvailableUpdate })
    this.scheduleCheckWhenDelayedUpdateClears()
    if (preserveAvailableUpdate) {
      return
    }
    status.sendSettledCheck({ state: 'not-available', userInitiated })
  }

  /** After check settlement, global errors belong only to active download/install flows. */
  ownsUpdaterError(): boolean {
    const { available, check, status } = this.updater
    return (
      check.attempts.activeEventId !== null ||
      available.downloadInFlight ||
      status.current.state === 'downloading' ||
      status.current.state === 'downloaded'
    )
  }

  cancelBackgroundCheck(options?: { includeUserInitiated?: boolean }): void {
    const { feed, check, status, nudges } = this.updater
    // Local and pinned jumps settle through their own handlers, which also restore the release feed.
    if (!feed.isRoutine || feed.isSelectingBuild) {
      return
    }
    const includeUserInitiated = options?.includeUserInitiated === true
    // The checking status keeps a manual check's ownership after its result event clears userInitiated.
    const isUserInitiated =
      check.userInitiated ||
      check.promotedToUserInitiated ||
      (status.current.state === 'checking' && status.current.userInitiated === true)
    if (isUserInitiated && !includeUserInitiated) {
      return
    }
    if (
      check.attempts.activeId === null &&
      !check.launchPending &&
      status.current.state !== 'checking'
    ) {
      return
    }
    check.attempts.finish()
    check.launchPending = false
    check.promotedToUserInitiated = false
    if (nudges.isAwaitingOutcome) {
      nudges.deferUntilRetry()
    }
    if (includeUserInitiated) {
      check.userInitiated = false
    }
    if (status.current.state === 'checking') {
      status.send({ state: 'idle' })
    }
  }

  private settleSilent(attemptId: number, userInitiated: boolean | undefined): void {
    const { check, status, nudges } = this.updater
    if (!check.attempts.isActive(attemptId)) {
      return
    }
    if (check.attempts.isAvailableEventPending(attemptId)) {
      return
    }
    if (status.current.state !== 'checking') {
      if (check.launchPending) {
        check.finish()
        const shouldRetrySoon = this.completeSilent(userInitiated)
        if (nudges.isAwaitingOutcome) {
          if (shouldRetrySoon) {
            nudges.deferUntilRetry()
            return
          }
          status.sendSettledCheck({ state: 'not-available', userInitiated })
        }
      }
      return
    }
    check.finish()
    this.completeSilent(userInitiated)
    status.sendSettledCheck({ state: 'not-available', userInitiated })
  }

  private completeSilent(
    userInitiated: boolean | undefined,
    options?: { preserveAvailableUpdate?: boolean }
  ): boolean {
    const { available, schedule } = this.updater
    const shouldRetrySoon = this.consumeShortRetryReason()
    if (!options?.preserveAvailableUpdate) {
      available.clear()
    }
    if (shouldRetrySoon) {
      // Last-good silent results remain release transitions; preserve the short publishing retry.
      schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
      return true
    }
    schedule.recordCompletedCheck()
    if (!userInitiated) {
      schedule.scheduleIn(AUTO_UPDATE_CHECK_INTERVAL_MS)
    }
    return false
  }

  private consumeShortRetryReason(): boolean {
    const { check } = this.updater
    if (check.publishingWindowLastGood !== null) {
      return true
    }
    return check.prereleaseFallback.consumeResult() !== null
  }

  /** Offer a held release when it clears instead of up to a day later. */
  private scheduleCheckWhenDelayedUpdateClears(): void {
    const { check, schedule } = this.updater
    if (!check.delayedUpdate) {
      return
    }
    const wakeMs = getDelayedUpdateWakeDelayMs(check.delayedUpdate, Date.now())
    if (wakeMs !== null) {
      schedule.scheduleIn(wakeMs)
    }
  }
}
