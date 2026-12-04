import { getGenericUpdateFeedOptions } from '../updater-generic-feed-options'
import type { NudgeConfig } from '../nudges/nudge-campaign'
import { AUTO_UPDATE_RETRY_INTERVAL_MS, type PendingOfferRefresh } from './updater-state'
import { UpdaterScheduling } from './updater-scheduling'

/**
 * replaced: a confirmed newer offer is published. kept: the offer and its download target stand.
 * failed: no native answer; the offer stands and the probe backs off. dropped: the download
 * target could not be re-established, so the offer was withdrawn for a fresh check.
 */
export type PendingOfferRefreshOutcome = 'replaced' | 'kept' | 'failed' | 'dropped'

/**
 * How a pending-offer refresh hands the updater back: the offer's feed is re-pinned when its
 * candidate is abandoned, and work that arrived during the refresh runs, fails or retries once
 * the refresh no longer owns electron-updater's shared check.
 */
export abstract class UpdaterPendingOfferRelease extends UpdaterScheduling {
  /**
   * The caller's wait is bounded, but electron-updater cannot cancel a check: until a timed-out
   * check settles, any new check would attach to it and its late result can still replace the
   * cached download target. So the refresh keeps the fence until then. A check that may never
   * settle must not trap work silently: what queued during the wait is settled now, and later work
   * fails fast (rejectWhileNativeCheckStuck). A late settlement re-pins the offer's feed and
   * releases the fence with nothing to replay.
   */
  protected releaseWhenNativeCheckSettles(
    refresh: PendingOfferRefresh,
    outcome: PendingOfferRefreshOutcome
  ): void {
    const nativeCheck = refresh.nativeCheck
    if (!nativeCheck) {
      this.releasePendingOfferRefresh(refresh, outcome)
      return
    }
    console.warn('[updater] pending offer refresh timed out; fencing updater until native settles')
    refresh.nativeTimedOut = true
    this.settleActionsQueuedBeforeTimeout(refresh, outcome)
    void nativeCheck.then(() => {
      try {
        this.restorePendingOfferFeed(refresh)
      } catch (error) {
        // Every later check pins its own feed; a stale pin cannot reach a download without one.
        console.warn('[updater] pending offer feed restore failed', error)
      }
      if (this.pendingOfferRefresh === refresh) {
        this.pendingOfferRefresh = null
      }
    })
  }

  /** The user's waiting Update or Check for Updates fails loudly; deferred checks retry later. */
  private settleActionsQueuedBeforeTimeout(
    refresh: PendingOfferRefresh,
    outcome: PendingOfferRefreshOutcome
  ): void {
    const userWaiting = refresh.downloadQueued || refresh.queuedMenuCheck !== null
    const deferredCheck = this.deferredBackgroundCheck !== null
    refresh.downloadQueued = false
    refresh.automaticDownloadRequested = false
    refresh.queuedMenuCheck = null
    // A deferred nudge stays uncommitted for the next nudge poll.
    this.deferredBackgroundCheck = null
    // Withdrawing the offer already armed the retry check.
    if (deferredCheck && outcome !== 'dropped') {
      this.scheduleAutomaticUpdateCheck(AUTO_UPDATE_RETRY_INTERVAL_MS)
    }
    if (userWaiting) {
      this.rejectWhileNativeCheckStuck(true)
    }
  }

  private releasePendingOfferRefresh(
    refresh: PendingOfferRefresh,
    outcome: PendingOfferRefreshOutcome
  ): void {
    if (this.pendingOfferRefresh === refresh) {
      this.pendingOfferRefresh = null
    }
    this.runActionsQueuedDuringRefresh(refresh, outcome)
  }

  protected restorePendingOfferFeed(refresh: PendingOfferRefresh): void {
    this.teamUpdateApproval = refresh.priorApproval
    this.releaseFeedUrl = refresh.priorFeedUrl
    if (refresh.priorFeedUrl) {
      this.getAutoUpdater().setFeedURL(getGenericUpdateFeedOptions(refresh.priorFeedUrl))
    }
  }

  protected deferBackgroundCheckUntilRefreshSettles(nudge: NudgeConfig | null): void {
    this.deferredBackgroundCheck = { nudge: nudge ?? this.deferredBackgroundCheck?.nudge ?? null }
  }

  private runActionsQueuedDuringRefresh(
    refresh: PendingOfferRefresh,
    outcome: PendingOfferRefreshOutcome
  ): void {
    const deferred = this.deferredBackgroundCheck
    this.deferredBackgroundCheck = null
    // Priority: the user's Update, then automatic mode's download (eligibility and mode re-checked
    // against the surviving offer), then Check for Updates, then a deferred routine check or nudge.
    // Each later action stands down on its own guards once an earlier one has started.
    if (refresh.downloadQueued) {
      this.downloadUpdate()
    } else if (refresh.automaticDownloadRequested) {
      this.downloadAvailableUpdateAutomatically()
    }
    if (refresh.queuedMenuCheck) {
      const { options } = refresh.queuedMenuCheck
      // Match launchPendingUserInitiatedCheckAfterInFlight: start after electron-updater's promise clears.
      setTimeout(() => this.checkForUpdatesFromMenu(options), 0)
    }
    if (!deferred) {
      return
    }
    setTimeout(() => {
      if (deferred.nudge) {
        this.applyUpdateNudge(deferred.nudge)
      } else if (outcome !== 'replaced' && !refresh.queuedMenuCheck) {
        // A replacement or the user's queued check already covers the due routine check.
        this.runBackgroundUpdateCheck()
      }
    }, 0)
  }

  protected abstract downloadUpdate(automatic?: boolean): void
  protected abstract downloadAvailableUpdateAutomatically(): void
  protected abstract applyUpdateNudge(nudge: NudgeConfig): void
}
