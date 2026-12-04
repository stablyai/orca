import type { BrowserWindow } from 'electron'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import type { LocalBuildFeed } from '../../local-builds/local-build-feed-server'
import type {
  DelayedUpdate,
  UpdateCheckOptions,
  UpdateSource,
  UpdateStatus
} from '../../../shared/updater/update-status-types'
import type { ReleaseChannel } from '../../../shared/updater/release-channel'
import type { AutomaticUpdateMode } from '../../../shared/updater/automatic-update-mode'
import type { PrimaryEventSuppression, UpdateCheckVariant } from './updater-types'
import type { TeamUpdateApproval, TeamUpdatePolicy } from '../releases/updater-release-policy'
import type { NudgeConfig } from '../nudges/nudge-campaign'

export const AUTO_UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const AUTO_UPDATE_RETRY_INTERVAL_MS = 60 * 60 * 1000
export const TEAM_POLICY_CHECK_RETRY_MS = 15_000
// #7576: back off persistent feed failures up to this cap; completed checks reset the cadence.
export const MAX_AUTO_UPDATE_RETRY_INTERVAL_MS = 6 * 60 * 60 * 1000
export const NUDGE_POLL_INTERVAL_MS = 30 * 60 * 1000
// Releases ship about twice a day; an unacted offer re-probes the feed so it never pins a superseded build.
export const PENDING_OFFER_PROBE_INTERVAL_MS = 60 * 60 * 1000
// Failed probes (e.g. offline right after wake) retry from this delay, doubling up to the probe interval.
export const PENDING_OFFER_PROBE_RETRY_MS = 5 * 60 * 1000
// Bounds each native check a refresh waits on; electron-updater's own socket timeout is 60s.
export const PENDING_OFFER_REFRESH_TIMEOUT_MS = 2 * 60 * 1000
export const NUDGE_ACTIVATION_COOLDOWN_MS = 5 * 60 * 1000
export const QUIT_AND_INSTALL_DELAY_MS = 100
export const PRE_QUIT_CLEANUP_TIMEOUT_MS = 2_500
// Required profile exports may each wait for a bounded writer request.
export const REQUIRED_PRE_QUIT_CLEANUP_TIMEOUT_MS = 90_000
export const UPDATE_CHECK_SILENT_SETTLE_DELAY_MS = 1_000
export const UPDATE_CHECK_STALL_TIMEOUT_MS = 45_000
export const NATIVE_CHECK_STUCK_MESSAGE = 'Update check timed out; restart Orca to check again.'
// Squirrel re-reads/verifies the bundle through localhost; report prolonged silence instead of leaving staging invisible.
export const MAC_DEFERRED_STAGING_TIMEOUT_MS = 120_000

export type CheckFailureSource = 'event' | 'promise' | 'fallback-promise'
export type MissingManifestPrereleaseFallbackResult = { userInitiated: boolean }
export type ReleaseFeedPreflightFailure = 'manifest-unavailable' | 'release-not-ready'
export type ReleaseFeedPreflightResult = 'ready' | 'not-available'
export type UpdateInstallMode =
  | 'interactive'
  | 'supervised-headless-serve'
  | 'unsupported-headless-serve'
export type PreQuitCleanupFailureMode = 'continue' | 'abort'
/** 'manual' is the local window's preload, which checkpoints the renderer before invoking; every other trigger needs main to. */
export type UpdateInstallTrigger = 'manual' | 'remote' | 'automatic' | 'team-policy'

/** The offer and the release policy a probe saw; a refresh commits only while both still hold. */
export type PendingOfferSnapshot = {
  offeredVersion: string
  generation: number
  policyKey: string
  team: TeamUpdatePolicy | undefined
}

/** A silent refresh of an unacted release offer; the offer stays authoritative until a newer one is confirmed. */
export type PendingOfferRefresh = PendingOfferSnapshot & {
  // The feed and approval the offer was found on; restored unless the refresh replaces the offer.
  priorFeedUrl: string | null
  priorApproval: TeamUpdateApproval | null
  // User actions that arrived mid-refresh run once it settles, against whichever offer survived.
  downloadQueued: boolean
  queuedMenuCheck: { options?: UpdateCheckOptions } | null
  // Automatic mode was switched on mid-refresh; re-judged against the surviving offer on release.
  automaticDownloadRequested: boolean
  // Settles with the refresh's native check. A timed-out check still owns electron-updater's
  // shared in-flight check and cache, so the refresh keeps ownership until this settles.
  nativeCheck: Promise<void> | null
  // The bounded wait expired with that check still live; new work fails fast instead of queueing.
  nativeTimedOut: boolean
}

export function isPendingTeamRestart(status: UpdateStatus): boolean {
  return (
    status.state === 'downloaded' &&
    status.requiredByTeam === true &&
    status.teamRestart?.phase !== 'manual' &&
    status.teamRestart?.phase !== 'retry-next-launch'
  )
}

// Typed preflight context keeps UI routing independent of error-text matching.
export class ReleaseFeedPreflightError extends Error {
  constructor(
    readonly reason: ReleaseFeedPreflightFailure,
    readonly releaseChannel: UpdateCheckVariant,
    message: string
  ) {
    super(message)
    this.name = 'ReleaseFeedPreflightError'
  }
}

export abstract class UpdaterState {
  protected getMainWindow: () => BrowserWindow | null = () => null
  protected currentStatus: UpdateStatus = { state: 'idle' }
  protected userInitiatedCheck = false
  protected onBeforeQuitCleanup: (() => void | Promise<void>) | null = null
  protected onBeforeQuitFailure: PreQuitCleanupFailureMode = 'continue'
  protected autoUpdaterInitialized = false
  // Modifier checks include prereleases but still pin a manifest-probed tag, skipping cancelled RCs.
  protected includePrereleaseActive = false
  protected availableVersion: string | null = null
  protected automaticDownloadOfferVersion: string | null = null
  protected automaticDownloadVersion: string | null = null
  protected getAutomaticUpdateMode: (() => AutomaticUpdateMode) | null = null
  protected getAutomaticUpdates: (() => boolean) | null = null
  protected availableReleaseUrl: string | null = null
  protected pendingCheckFailureKey: string | null = null
  protected pendingCheckFailurePromise: Promise<void> | null = null
  protected autoUpdateCheckTimer: ReturnType<typeof setTimeout> | null = null
  protected nudgeCheckTimer: ReturnType<typeof setTimeout> | null = null
  protected pendingOfferProbeTimer: ReturnType<typeof setTimeout> | null = null
  // Version of the unacted release offer the probe tracks; null when no offer is probeable.
  protected pendingOfferProbeVersion: string | null = null
  // Focus/resume probes only once this time passes; failures move it by a short backoff, not a full interval.
  protected nextPendingOfferProbeAt: number | null = null
  protected pendingOfferProbeFailures = 0
  // Bumped whenever tracking resets so a probe that resolves late cannot act on a replaced offer.
  protected pendingOfferProbeGeneration = 0
  protected pendingOfferProbeInFlight = false
  protected pendingOfferRefresh: PendingOfferRefresh | null = null
  // The concrete release feed the last release pin chose (the offer's download source).
  protected releaseFeedUrl: string | null = null
  // The in-flight check pinned a paired client's exact release tag.
  protected exactReleaseTargetCheck = false
  // The committed offer is a paired client's exact release tag; it must not be superseded.
  protected exactReleaseTargetActive = false
  // A routine check or nudge that came due during a refresh; it runs once the refresh settles.
  protected deferredBackgroundCheck: { nudge: NudgeConfig | null } | null = null
  protected pendingQuitAndInstallTimer: ReturnType<typeof setTimeout> | null = null
  protected macInstallerStagingVersion: string | null = null
  protected macDeferredStagingTimer: ReturnType<typeof setTimeout> | null = null
  protected quitAndInstallInProgress = false
  protected cancelRendererInstallPreparation: (() => void) | null = null
  protected updateInstallMode: UpdateInstallMode = 'interactive'
  protected lastInstallDeferralVersion = {
    download: null as string | null,
    install: null as string | null
  }
  // Late errors after commit must not clear quittingForUpdate or dock activate could reopen mid-install.
  protected updateInstallCommitted = false
  // Only native-invoked failures can recover; pre-native errors must not clear quittingForUpdate.
  protected quitAndInstallNativeInvoked = false
  protected persistLastUpdateCheckAt: ((timestamp: number) => void) | null = null
  protected _getLastUpdateCheckAt: (() => number | null) | null = null
  protected backgroundCheckLaunchPending = false
  // Retain promotion on the launch because its error event can precede the promise catch.
  protected backgroundCheckPromotedToUserInitiated = false
  protected updateCheckStallTimer: ReturnType<typeof setTimeout> | null = null
  protected updateCheckSilentSettleTimer: ReturnType<typeof setTimeout> | null = null
  protected updateCheckAttemptSequence = 0
  protected activeUpdateCheckAttemptId: number | null = null
  protected activeUpdateCheckLaunchAttemptId: number | null = null
  protected activeUpdateCheckEventAttemptId: number | null = null
  protected updateAvailableEventPendingAttemptId: number | null = null
  protected pendingUserInitiatedCheckAfterInFlight: UpdateCheckOptions | null = null
  protected activeUpdateNudgeId: string | null = null
  protected awaitingNudgeCheckOutcome = false
  protected nudgeCheckInFlight = false
  protected lastNudgeCheckAt = 0
  protected publishingWindowLastGoodCheck: { lastGoodTag: string } | null = null
  protected pendingPrereleaseFallback: {
    primaryTag: string
    fallbackTag: string
    // Primary cleanup may run after fallback starts; fallback needs attempt-scoped state, not mutable globals.
    userInitiated: boolean
    suppressedPrimaryPromiseFailureKey: string | null
    suppressedPrimaryEventFailure: PrimaryEventSuppression | null
    suppressedFallbackPromiseFailureKey: string | null
    suppressedFallbackEventFailureKey: string | null
    fallbackResultHandled: boolean
    fallbackCheckingForUpdateSeen: boolean
    retryLaunched: boolean
  } | null = null

  protected _getPendingUpdateNudgeId: (() => string | null) | null = null
  protected _getDismissedUpdateNudgeId: (() => string | null) | null = null
  protected _setPendingUpdateNudgeId: ((id: string | null) => void) | null = null
  protected _setDismissedUpdateNudgeId: ((id: string | null) => void) | null = null
  // Guard duplicate download calls before status changes to downloading.
  protected downloadInFlight = false
  /** Guards the macOS `activate` handler from reopening the old version while ShipIt replaces the .app bundle. */
  protected quittingForUpdate = false
  protected autoUpdater: ElectronAutoUpdater | null = null
  protected activeUpdateSource: 'release' | UpdateSource = 'release'
  protected activeLocalBuildFeed: LocalBuildFeed | null = null
  protected localBuildSelectionInProgress = false
  // Dev-channel/tag jumps permit intentional downgrade from the real release feed.
  protected pinnedBuildSelectionInProgress = false
  // Pinned release tags still represent deliberate downgrades; bypass newer-only gates.
  protected isPinnedBuildActive = false
  protected getReleaseChannelOverride: (() => ReleaseChannel | null) | null = null
  protected getTeamUpdatePolicy: (() => TeamUpdatePolicy | undefined) | null = null
  protected teamUpdateApproval: TeamUpdateApproval | null = null
  protected teamPolicyCheckPending = false
  protected teamControlledPrerelease = false
  protected implicitInstallOnQuit = false
  protected macTeamDownloadDeferred = false
  protected getUpdateDelayDays: (() => number) | null = null
  // Newest release the last release-feed check withheld for the user's delay.
  protected delayedUpdate: DelayedUpdate | null = null
  // One-off bypass for the next feed pin; cleared as soon as it is consumed.
  protected ignoreUpdateDelayOnce = false

  protected consecutiveAutomaticRetrySchedules = 0
  protected readonly installFailureCauseMaxLength = 200

  constructor() {}

  // Resolve the lifecycle owner each time; setup can lag behind a replacement window.
  /** A timed-out refresh still fences a native check that may never settle. */
  protected isNativeCheckStuck(): boolean {
    return this.pendingOfferRefresh?.nativeTimedOut === true
  }

  protected sendToMainWindow(channel: string, ...args: unknown[]): void {
    const win = this.getMainWindow()
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      return
    }
    try {
      win.webContents.send(channel, ...args)
    } catch {
      // Native teardown can race the guards; delivery must not interrupt updater progress.
    }
  }
}
