import { createRequire } from 'node:module'
import { AUTO_UPDATE_CHECK_INTERVAL_MS } from '#shared/updater/automatic-update-mode'
import type { AppUpdateOutcome } from '#shared/telemetry/schemas/telemetry-app-event-schemas'
import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import type { ElectronAutoUpdater } from '../electron-updater-loader'
import type { UpdateCheckVariant } from './updater-types'

export { AUTO_UPDATE_CHECK_INTERVAL_MS }
export const AUTO_UPDATE_RETRY_INTERVAL_MS = 60 * 60 * 1000
export const MAX_AUTO_DOWNLOAD_ATTEMPTS = 2
export const AUTO_DOWNLOAD_STALL_TIMEOUT_MS = 5 * 60 * 1000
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

type UpdaterOutcomeSink = (outcome: AppUpdateOutcome) => void
let updaterOutcomeSink: UpdaterOutcomeSink | null = null

export function setUpdaterOutcomeSink(sink: UpdaterOutcomeSink | null): void {
  updaterOutcomeSink = sink
}

export function recordUpdaterOutcome(outcome: AppUpdateOutcome): void {
  try {
    updaterOutcomeSink?.(outcome)
  } catch {
    // Telemetry failures must never interrupt update download, restart, or quit bookkeeping.
  }
}

export type DownloadCancellationToken = Parameters<ElectronAutoUpdater['downloadUpdate']>[0]

function isDownloadCancellationToken(
  value: unknown
): value is NonNullable<DownloadCancellationToken> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'cancel' in value &&
    typeof value.cancel === 'function' &&
    'dispose' in value &&
    typeof value.dispose === 'function'
  )
}

export function createDownloadCancellationToken(): DownloadCancellationToken {
  try {
    const runtime: unknown = createRequire(require.resolve('electron-updater'))(
      'builder-util-runtime'
    )
    if (
      typeof runtime === 'object' &&
      runtime !== null &&
      'CancellationToken' in runtime &&
      typeof runtime.CancellationToken === 'function'
    ) {
      const token: unknown = Reflect.construct(runtime.CancellationToken, [])
      return isDownloadCancellationToken(token) ? token : undefined
    }
  } catch {
    // Fall back to undefined when optional runtime token is unavailable.
  }
  return undefined
}
