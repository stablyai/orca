import { isBenignCheckFailure } from '../releases/updater-fallback'
import { ReleaseFeedPreflightError } from './updater-state'
import type { CheckFailureSource } from './updater-state'
import { getCheckFailureKey } from '../releases/prerelease-fallback'
import { UpdaterReleaseFeed } from '../releases/updater-release-feed'
import { updaterCodedMessage } from '../../../shared/updater/updater-failure-copy'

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

export abstract class UpdaterCheckFailure extends UpdaterReleaseFeed {
  protected async sendCheckFailureStatus(
    message: string,
    userInitiated?: boolean,
    source: CheckFailureSource = 'promise',
    sourceError?: unknown
  ): Promise<void> {
    if (this.activeUpdateSource === 'local') {
      this.sendLocalBuildErrorAndRestore(message, userInitiated)
      return
    }
    if (this.isPinnedBuildActive) {
      // Restore the release feed before reporting a failed pinned jump or it blocks all future background checks.
      this.clearAvailableUpdateContext()
      this.restoreReleaseUpdateSource()
      this.sendSettledCheckStatus({ state: 'error', message, userInitiated })
      return
    }
    const failureKey = getCheckFailureKey(message, userInitiated)
    if (this.prereleaseFallback.consumeSuppressedPromise(source, failureKey)) {
      return
    }
    if (
      this.retryPrereleaseFallbackAfterMissingManifest(
        message,
        userInitiated,
        source,
        failureKey,
        sourceError
      )
    ) {
      return
    }
    if (this.pendingCheckFailureKey === failureKey && this.pendingCheckFailurePromise) {
      return this.pendingCheckFailurePromise
    }

    const handleFailure = async (): Promise<void> => {
      if (isBenignCheckFailure(message) || isRetryableReleaseFeedPreflightFailure(sourceError)) {
        // Transient feed failures need retries; persisting their timestamp would suppress the next startup check.
        console.warn('[updater] benign check failure:', message)
        this.clearAvailableUpdateContext()
        this.scheduleAutomaticUpdateCheck(this.getAutomaticRetryInterval())
        if (userInitiated) {
          // User clicks need visible feedback distinguishing incomplete releases from transport failure.
          this.sendSettledCheckStatus({
            state: 'error',
            ...updaterCodedMessage(
              isStableReleaseNotReadyFailure(sourceError)
                ? 'releaseNotReady'
                : 'updateServerUnreachable'
            ),
            userInitiated: true
          })
        } else {
          if (isRetryableReleaseFeedPreflightFailure(sourceError)) {
            // Keep the campaign pending through transient probe failures so the short retry can surface it.
            this.nudgeCampaign.deferUntilRetry()
          }
          this.sendSettledCheckStatus({ state: 'idle' })
        }
        return
      }
      this.clearAvailableUpdateContext()
      this.persistLastUpdateCheckAt?.(Date.now())
      if (!userInitiated) {
        this.scheduleAutomaticUpdateCheck(this.getAutomaticRetryInterval())
      }
      this.sendSettledCheckStatus({ state: 'error', message, userInitiated })
    }

    this.pendingCheckFailureKey = failureKey
    this.pendingCheckFailurePromise = handleFailure().finally(() => {
      if (this.pendingCheckFailureKey === failureKey) {
        this.pendingCheckFailureKey = null
        this.pendingCheckFailurePromise = null
      }
    })
    return this.pendingCheckFailurePromise
  }

  protected abstract getAutomaticRetryInterval(): number
}
