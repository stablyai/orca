import { writeMainThreadDiagnosticMarker } from '../../diagnostics/main-thread-churn-probe'
import type { DelayedUpdate, UpdateCheckOptions } from '#shared/updater/update-status-types'
import { prepareElectronUpdaterProxySession } from '../lifecycle/electron-updater-proxy-session'
import { PrereleaseFallback } from '../releases/prerelease-fallback'
import type { UpdateFeed } from '../releases/update-feed'
import { UpdateCheckAttempts } from './update-check-attempts'

/** The update check under way: who asked for it, how far it got and what its feed held back. */
export class UpdateCheckRun {
  readonly attempts: UpdateCheckAttempts
  readonly prereleaseFallback = new PrereleaseFallback()
  private isUserInitiated = false
  private isLaunchPending = false
  // Retain promotion on the launch because its error event can precede the promise catch.
  private isPromoted = false
  private queued: UpdateCheckOptions | null = null
  private lastGoodFeed: { lastGoodTag: string } | null = null
  // Newest release the last release-feed check withheld for the user's delay.
  private heldUpdate: DelayedUpdate | null = null

  constructor(
    private readonly updater: {
      feed: UpdateFeed
      onStall: () => void
    }
  ) {
    this.attempts = new UpdateCheckAttempts(updater.onStall)
  }

  get userInitiated(): boolean {
    return this.isUserInitiated
  }

  get launchPending(): boolean {
    return this.isLaunchPending && this.attempts.activeId !== null
  }

  get promotedToUserInitiated(): boolean {
    return this.isPromoted
  }

  get settledUserInitiated(): boolean | undefined {
    return this.isUserInitiated || this.isPromoted || undefined
  }

  /** The person's check to run once this one settles. */
  get queuedUserCheck(): UpdateCheckOptions | null {
    return this.queued
  }

  get publishingWindowLastGood(): { lastGoodTag: string } | null {
    return this.lastGoodFeed
  }

  get delayedUpdate(): DelayedUpdate | null {
    return this.heldUpdate
  }

  begin(): number {
    this.isLaunchPending = false
    const attemptId = this.attempts.begin()
    // Timestamp attempts to correlate recurring retry-cadence warnings (#7576).
    writeMainThreadDiagnosticMarker('updater-check-attempt')
    return attemptId
  }

  beginInBackground(): number {
    const attemptId = this.begin()
    // Track launch before delayed checking events so rapid focus/resume cannot start duplicates.
    this.isLaunchPending = true
    this.isPromoted = false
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

  /** Launches the same attempt again, on whichever feed is now set. */
  relaunch(attemptId: number, userInitiated: boolean): Promise<unknown> {
    this.isUserInitiated = userInitiated
    this.isLaunchPending = !userInitiated
    this.attempts.armStallTimer(attemptId)
    return this.launch(attemptId)
  }

  claimForUser(): void {
    this.isUserInitiated = true
  }

  releaseFromUser(): void {
    this.isUserInitiated = false
  }

  /** Someone asked for a check while this one runs; it now answers them. */
  promoteToUserInitiated(): void {
    this.isPromoted = true
    this.attempts.rearmStallTimer()
  }

  queueUserCheck(options: UpdateCheckOptions): void {
    this.queued = options
  }

  clearQueuedUserCheck(): void {
    this.queued = null
  }

  endLaunch(): void {
    this.isLaunchPending = false
  }

  /** Ends the launch and who asked for it, leaving the attempt open. */
  forgetLaunch(): void {
    this.isLaunchPending = false
    this.isPromoted = false
    this.isUserInitiated = false
  }

  /** Makes way for an install or a policy hold, keeping who asked. */
  stop(): void {
    this.attempts.finish()
    this.isLaunchPending = false
  }

  finish(): void {
    this.attempts.finish()
    this.forgetLaunch()
  }

  setFeedFallbacks(
    prereleaseFallback: Parameters<PrereleaseFallback['arm']>[0],
    lastGoodTag?: string | null
  ): void {
    this.prereleaseFallback.arm(prereleaseFallback)
    // While the newest tag publishes, a verified last-good feed lets electron-updater emit a real result.
    this.lastGoodFeed = lastGoodTag ? { lastGoodTag } : null
  }

  clearFeedFallbacks(): void {
    this.prereleaseFallback.clear()
    this.lastGoodFeed = null
  }

  endPublishingWindow(): void {
    this.lastGoodFeed = null
  }

  recordDelayedUpdate(delayedUpdate: DelayedUpdate | null): void {
    this.heldUpdate = delayedUpdate
  }
}
