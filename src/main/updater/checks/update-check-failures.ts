import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'
import { classifyUpdaterCheckFailure, trackUpdaterOutcome } from '../../telemetry/updater-telemetry'
import type { AvailableUpdate } from '../lifecycle/available-update'
import type { UpdateStatusPublisher } from '../lifecycle/update-status-publisher'
import type { UpdaterSettings } from '../lifecycle/updater-settings'
import {
  AUTO_UPDATE_RETRY_INTERVAL_MS,
  ReleaseFeedPreflightError,
  type CheckFailureSource
} from '../lifecycle/updater-state'
import type { UpdateNudgeCampaign } from '../nudges/update-nudge-campaign'
import { getCheckFailureKey } from '../releases/prerelease-fallback'
import type { UpdateFeed } from '../releases/update-feed'
import { isBenignCheckFailure } from '../releases/updater-fallback'
import { getReleaseDownloadUrl } from '../releases/updater-release-readiness'
import type { UpdateCheckResults } from './update-check-results'
import type { UpdateCheckRun } from './update-check-run'
import type { UpdateCheckSchedule } from './update-check-schedule'

function isRetryableReleaseFeedPreflightFailure(sourceError: unknown): boolean {
  return (
    sourceError instanceof ReleaseFeedPreflightError &&
    (sourceError.reason === 'release-not-ready' || sourceError.reason === 'manifest-unavailable')
  )
}

function isStableReleaseNotReadyFailure(sourceError: unknown): boolean {
  return (
    sourceError instanceof ReleaseFeedPreflightError &&
    sourceError.reason === 'release-not-ready' &&
    sourceError.releaseChannel === 'default'
  )
}

/** Decides what a failed check becomes: a retry on another feed, a later check or a visible error. */
export class UpdateCheckFailures {
  private pendingKey: string | null = null
  private pendingReport: Promise<void> | null = null

  constructor(
    private readonly updater: {
      settings: UpdaterSettings
      feed: UpdateFeed
      available: AvailableUpdate
      check: UpdateCheckRun
      status: UpdateStatusPublisher
      schedule: UpdateCheckSchedule
      results: UpdateCheckResults
      nudges: UpdateNudgeCampaign
    }
  ) {}

  async report(
    message: string,
    userInitiated?: boolean,
    source: CheckFailureSource = 'promise',
    sourceError?: unknown
  ): Promise<void> {
    const { settings, feed, available, check, status, schedule, nudges } = this.updater
    if (feed.source === 'local') {
      status.sendLocalBuildError(message, userInitiated)
      return
    }
    if (feed.isPinnedBuild) {
      // Restore the release feed before reporting a failed pinned jump or it blocks all future background checks.
      available.clear()
      feed.restoreRelease()
      status.sendSettledCheck({ state: 'error', message, userInitiated })
      return
    }
    const failureKey = getCheckFailureKey(message, userInitiated)
    if (check.prereleaseFallback.consumeSuppressedPromise(source, failureKey)) {
      return
    }
    if (this.retryPrereleaseFallback(message, userInitiated, source, failureKey, sourceError)) {
      return
    }
    if (this.pendingKey === failureKey && this.pendingReport) {
      return this.pendingReport
    }

    const handleFailure = async (): Promise<void> => {
      if (isBenignCheckFailure(message) || isRetryableReleaseFeedPreflightFailure(sourceError)) {
        const codedKey = isStableReleaseNotReadyFailure(sourceError)
          ? 'releaseNotReady'
          : 'updateServerUnreachable'
        trackUpdaterOutcome({
          outcome: 'check_failed',
          reason: classifyUpdaterCheckFailure({ message, sourceError }),
          userInitiated: Boolean(userInitiated)
        })
        // Transient feed failures need retries; persisting their timestamp would suppress the next startup check.
        console.warn('[updater] benign check failure:', message)
        available.clear()
        schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
        if (userInitiated) {
          // User clicks need visible feedback distinguishing incomplete releases from transport failure.
          status.sendSettledCheck({
            state: 'error',
            ...updaterCodedMessage(codedKey),
            userInitiated: true
          })
        } else {
          if (isRetryableReleaseFeedPreflightFailure(sourceError)) {
            // Keep the campaign pending through transient probe failures so the short retry can surface it.
            nudges.deferUntilRetry()
          }
          status.sendSettledCheck({ state: 'idle' })
        }
        return
      }
      trackUpdaterOutcome({
        outcome: 'check_failed',
        reason: classifyUpdaterCheckFailure({ message, sourceError }),
        userInitiated: Boolean(userInitiated)
      })
      available.clear()
      settings.saveLastCheckAt()
      if (!userInitiated) {
        schedule.scheduleIn(AUTO_UPDATE_RETRY_INTERVAL_MS)
      }
      status.sendSettledCheck({ state: 'error', message, userInitiated })
    }

    this.pendingKey = failureKey
    this.pendingReport = handleFailure().finally(() => {
      if (this.pendingKey === failureKey) {
        this.pendingKey = null
        this.pendingReport = null
      }
    })
    return this.pendingReport
  }

  private retryPrereleaseFallback(
    message: string,
    userInitiated: boolean | undefined,
    source: CheckFailureSource,
    failureKey: string,
    sourceError?: unknown
  ): boolean {
    const { feed, check, results } = this.updater
    const attemptId = check.attempts.activeId
    if (attemptId === null) {
      return false
    }
    // A published tag may lack its manifest briefly; retry once on the previous feed for normal not-available handling.
    const retry = check.prereleaseFallback.beginRetry({
      message,
      userInitiated: Boolean(userInitiated),
      source,
      failureKey,
      error: sourceError
    })
    if (!retry) {
      return false
    }
    const url = getReleaseDownloadUrl(retry.fallbackTag)
    console.info(
      `[updater] prerelease manifest missing for ${retry.primaryTag}; retrying once against ${url}`
    )
    feed.pointAt(url)
    void check
      .relaunch(attemptId, Boolean(userInitiated))
      .then(() => results.settleAfterGrace(attemptId))
      .catch((err) => {
        if (!check.attempts.isActive(attemptId)) {
          return
        }
        const fallbackMessage = String(err?.message ?? err)
        if (userInitiated) {
          check.releaseFromUser()
        } else {
          check.endLaunch()
        }
        check.prereleaseFallback.suppressEventFailure(fallbackMessage)
        check.prereleaseFallback.consumeResult()
        void this.report(fallbackMessage, userInitiated, 'fallback-promise', err)
      })
    return true
  }
}
