import { writeMainThreadDiagnosticMarker } from '../../diagnostics/main-thread-churn-probe'
import type { DelayedUpdate, UpdateCheckOptions } from '../../../shared/updater/update-status-types'
import { prepareElectronUpdaterProxySession } from '../lifecycle/electron-updater-proxy-session'
import { PrereleaseFallback } from '../releases/prerelease-fallback'
import type { UpdateFeed } from '../releases/update-feed'
import { UpdateCheckAttempts } from './update-check-attempts'

/** The update check under way: who asked for it, how far it got and what its feed held back. */
export class UpdateCheckRun {
  readonly attempts: UpdateCheckAttempts
  readonly prereleaseFallback = new PrereleaseFallback()
  userInitiated = false
  launchPending = false
  // Retain promotion on the launch because its error event can precede the promise catch.
  promotedToUserInitiated = false
  queuedUserCheck: UpdateCheckOptions | null = null
  publishingWindowLastGood: { lastGoodTag: string } | null = null
  // Newest release the last release-feed check withheld for the user's delay.
  delayedUpdate: DelayedUpdate | null = null

  constructor(
    private readonly updater: {
      feed: UpdateFeed
      onStall: () => void
    }
  ) {
    this.attempts = new UpdateCheckAttempts(updater.onStall)
  }

  get settledUserInitiated(): boolean | undefined {
    return this.userInitiated || this.promotedToUserInitiated || undefined
  }

  begin(): number {
    const attemptId = this.attempts.begin()
    // Timestamp attempts to correlate recurring retry-cadence warnings (#7576).
    writeMainThreadDiagnosticMarker('updater-check-attempt')
    return attemptId
  }

  async launch(attemptId: number): Promise<unknown> {
    if (!this.attempts.isActive(attemptId)) {
      return
    }
    prepareElectronUpdaterProxySession()
    this.attempts.markLaunched(attemptId)
    return this.updater.feed.autoUpdater().checkForUpdates()
  }

  finish(): void {
    this.attempts.finish()
    this.launchPending = false
    this.promotedToUserInitiated = false
    this.userInitiated = false
  }
}
