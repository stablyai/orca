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
import type { UpdateCheckVariant } from './updater-types'
import type { TeamUpdateApproval, TeamUpdatePolicy } from '../releases/updater-release-policy'
import { getAppProfile } from '../../app-profiles/app-profile'
import { PrereleaseFallback } from '../releases/prerelease-fallback'
import { UpdateNudgeCampaign } from '../nudges/update-nudge-campaign'

export const AUTO_UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000
export const AUTO_UPDATE_RETRY_INTERVAL_MS = 60 * 60 * 1000
export const TEAM_POLICY_CHECK_RETRY_MS = 15_000
// #7576: back off persistent feed failures up to this cap; completed checks reset the cadence.
export const MAX_AUTO_UPDATE_RETRY_INTERVAL_MS = 6 * 60 * 60 * 1000
export const NUDGE_POLL_INTERVAL_MS = 30 * 60 * 1000
export const NUDGE_ACTIVATION_COOLDOWN_MS = 5 * 60 * 1000
export const QUIT_AND_INSTALL_DELAY_MS = 100
export const PRE_QUIT_CLEANUP_TIMEOUT_MS = 2_500
// Required profile exports may each wait for a bounded writer request.
export const REQUIRED_PRE_QUIT_CLEANUP_TIMEOUT_MS = 90_000
export const UPDATE_CHECK_SILENT_SETTLE_DELAY_MS = 1_000
export const UPDATE_CHECK_STALL_TIMEOUT_MS = 45_000
// Squirrel re-reads/verifies the bundle through localhost; report prolonged silence instead of leaving staging invisible.
export const MAC_DEFERRED_STAGING_TIMEOUT_MS = 120_000

export type CheckFailureSource = 'event' | 'promise' | 'fallback-promise'
export type ReleaseFeedPreflightFailure = 'manifest-unavailable' | 'release-not-ready'
export type UpdateInstallMode =
  | 'interactive'
  | 'supervised-headless-serve'
  | 'unsupported-headless-serve'
export type PreQuitCleanupFailureMode = 'continue' | 'abort'
/** 'manual' is the local window's preload, which checkpoints the renderer before invoking; every other trigger needs main to. */
export type UpdateInstallTrigger = 'manual' | 'remote' | 'automatic' | 'team-policy'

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
  /** A profile app runs the default app's code through its links, so it has no updater. */
  protected inAppProfile(): boolean {
    return getAppProfile() !== null
  }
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
  protected pendingUserInitiatedCheckAfterInFlight: UpdateCheckOptions | null = null
  protected publishingWindowLastGoodCheck: { lastGoodTag: string } | null = null
  protected readonly prereleaseFallback = new PrereleaseFallback()
  protected readonly nudgeCampaign = new UpdateNudgeCampaign()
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

  constructor() {}

  // Resolve the lifecycle owner each time; setup can lag behind a replacement window.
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
