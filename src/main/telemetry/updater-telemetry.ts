import { isTelemetryEnabled, track } from './client'
import { mapLinuxPackageTypeTelemetry } from './linux-platform-props'
import {
  getCachedLinuxPackageType,
  readLinuxPackageType,
  type LinuxPackageType
} from '../updater/linux-package/linux-update-package-type'
import {
  ReleaseFeedPreflightError,
  type UpdateInstallTrigger
} from '../updater/lifecycle/updater-state'
import {
  isGitHubReleaseTransitionFailure,
  isMissingUpdateManifestFailure,
  isReleaseAssetsPublishingFailure
} from '../updater/releases/updater-fallback'
import type { LinuxPackageRecoveryUnavailableReason } from '../updater/linux-package/linux-package-update-recovery'
import {
  isWindowsSignatureCheckUnavailableFailure,
  isWindowsSignatureMismatchFailure
} from '../../shared/updater/updater-windows-signature-check'
import type { UpdateInstallBlock, UpdateStatus } from '../../shared/updater/update-status-types'
import type {
  AppUpdateOutcome,
  AppUpdateOutcomeReason,
  AppUpdateTrigger
} from '../../shared/telemetry/schemas/telemetry-updater-event-schemas'

const RECOVERY_REASON_MAP: Record<LinuxPackageRecoveryUnavailableReason, AppUpdateOutcomeReason> = {
  missing: 'missing',
  'not-regular': 'not_regular',
  'hash-mismatch': 'hash_mismatch',
  'read-failed': 'read_failed',
  'no-sudo': 'no_sudo',
  'no-package-manager': 'no_package_manager',
  'invalid-package-path': 'invalid_package_path'
}
const INSTALL_TRIGGER_MAP: Record<UpdateInstallTrigger, AppUpdateTrigger> = {
  manual: 'manual',
  automatic: 'automatic',
  'team-policy': 'team_policy',
  remote: 'remote'
}
const INSTALL_BLOCK_MAP: Record<UpdateInstallBlock['reason'], AppUpdateOutcomeReason> = {
  'running-instances': 'running_instances',
  busy: 'busy',
  unresponsive: 'unresponsive'
}
const CODED_REASON_MAP: Record<string, AppUpdateOutcomeReason> = {
  teamUpdatePolicy: 'team_policy',
  releaseNotReady: 'release_not_ready',
  updateServerUnreachable: 'network_unreachable',
  releaseListUnreadable: 'manifest_invalid',
  releaseListFailed: 'http_status',
  releaseRepoNotFound: 'http_status',
  linuxPackageExternallyManaged: 'externally_managed',
  linuxPackageMarkerUnusable: 'marker_unusable',
  linuxPackageMetadataUnusable: 'metadata_unusable',
  runningInstancesCheckFailed: 'running_instances',
  automaticInstallTerminalBusy: 'busy',
  automaticInstallCheckpointFailed: 'checkpoint_failed',
  macStagingTimeout: 'staging_timeout',
  serveNotSupervised: 'serve_not_supervised',
  serveRestartPrepareFailed: 'serve_handoff_failed',
  unsignedDevChannel: 'signature_check_blocked'
}

const NETWORK_CODE_RE =
  /^(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ECONNABORTED|ENETUNREACH|EHOSTUNREACH|EPIPE|EAI_AGAIN)$/
const PERMISSION_CODE_RE = /^(?:EACCES|EPERM|EROFS)$/
const HTTP_STATUS_RE =
  /\bhttp\s+[45]\d{2}\b|\bstatus\s*(?:code)?\s*:?\s*[45]\d{2}\b|\b(?:403|404|500|502|503|504)\b/
const CHECK_NETWORK_RE =
  /err_(?:internet_disconnected|name_not_resolved|connection_refused|connection_reset|network_changed|proxy_connection_failed|address_unreachable)|net::err_failed/
const DOWNLOAD_NETWORK_RE =
  /err_(?:internet_disconnected|connection_|network_|timed_out|name_not_resolved|content_length_mismatch|incomplete_chunked_encoding)|net::err_failed|socket hang up|timed out/
const PERMISSION_RE =
  /\b(?:eacces|eperm|erofs|noexec)\b|permission denied|operation not permitted|read-only file system/

function errorInfo(message?: string, error?: unknown, messageCode?: string) {
  const errObj = error && typeof error === 'object' ? (error as Record<string, unknown>) : null
  const rawText =
    `${message ?? ''} ${error instanceof Error ? error.message : typeof error === 'string' ? error : ''}`.trim()
  const coded =
    errObj?.coded && typeof errObj.coded === 'object'
      ? (errObj.coded as Record<string, unknown>)
      : null
  return {
    rawText,
    normalized: rawText.toLowerCase(),
    code: typeof errObj?.code === 'string' ? errObj.code.toUpperCase() : '',
    name: error instanceof Error ? error.name : '',
    statusCode: typeof errObj?.statusCode === 'number' ? errObj.statusCode : null,
    messageCode:
      messageCode ?? (typeof coded?.messageCode === 'string' ? coded.messageCode : undefined)
  }
}

const isHttpErrorCode = (s: number | null) => s !== null && s >= 400 && s < 600

export const mapLinuxPackageRecoveryUnavailableReason = (
  reason: LinuxPackageRecoveryUnavailableReason
): AppUpdateOutcomeReason => RECOVERY_REASON_MAP[reason]

export function classifyUpdaterCheckFailure(input: {
  message?: string
  sourceError?: unknown
  messageCode?: string
}): AppUpdateOutcomeReason {
  const { rawText, normalized, code, name, statusCode, messageCode } = errorInfo(
    input.message,
    input.sourceError,
    input.messageCode
  )
  if (messageCode?.startsWith('rateLimited')) {
    return 'rate_limited'
  }
  if (messageCode && messageCode in CODED_REASON_MAP) {
    return CODED_REASON_MAP[messageCode]
  }
  if (input.sourceError instanceof ReleaseFeedPreflightError) {
    return input.sourceError.reason === 'release-not-ready'
      ? 'release_not_ready'
      : 'manifest_invalid'
  }
  return statusCode === 407 ||
    /err_proxy_auth_requested|proxy authentication|\b407\b/.test(normalized)
    ? 'proxy_auth'
    : statusCode === 429 || /rate limit|x-ratelimit|\b429\b/.test(normalized)
      ? 'rate_limited'
      : code === 'ETIMEDOUT' ||
          name === 'TimeoutError' ||
          /err_(?:connection_)?timed_out|timed out|timeout/.test(normalized)
        ? 'timeout'
        : NETWORK_CODE_RE.test(code) || CHECK_NETWORK_RE.test(normalized)
          ? 'network_unreachable'
          : isReleaseAssetsPublishingFailure(rawText) ||
              isGitHubReleaseTransitionFailure(normalized) ||
              isMissingUpdateManifestFailure(rawText)
            ? 'release_not_ready'
            : /yaml|invalid manifest|cannot parse|malformed/.test(normalized)
              ? 'manifest_invalid'
              : isHttpErrorCode(statusCode) || HTTP_STATUS_RE.test(normalized)
                ? 'http_status'
                : 'unclassified_check_error'
}

export function classifyUpdaterDownloadFailure(input: {
  message?: string
  error?: unknown
  messageCode?: string
}): AppUpdateOutcomeReason {
  const { normalized, code, statusCode, messageCode } = errorInfo(
    input.message,
    input.error,
    input.messageCode
  )
  return messageCode && messageCode in CODED_REASON_MAP
    ? CODED_REASON_MAP[messageCode]
    : /sha512|sha256|checksum|hash mismatch|integrity/.test(normalized)
      ? 'checksum_mismatch'
      : code === 'ENOSPC' || /enospc|no space left|disk full/.test(normalized)
        ? 'disk_space'
        : isHttpErrorCode(statusCode) ||
            HTTP_STATUS_RE.test(normalized) ||
            /\b(?:407|429)\b/.test(normalized)
          ? 'http_status'
          : code === 'ETIMEDOUT' ||
              NETWORK_CODE_RE.test(code) ||
              DOWNLOAD_NETWORK_RE.test(normalized)
            ? 'network_interrupted'
            : 'unclassified_download_error'
}

export function classifyUpdaterInstallFailure(input: {
  message?: string
  error?: unknown
  messageCode?: string
  installBlockReason?: UpdateInstallBlock['reason']
}): AppUpdateOutcomeReason {
  if (input.installBlockReason) {
    return INSTALL_BLOCK_MAP[input.installBlockReason]
  }
  const { rawText, normalized, code, messageCode } = errorInfo(
    input.message,
    input.error,
    input.messageCode
  )
  return messageCode && messageCode in CODED_REASON_MAP
    ? CODED_REASON_MAP[messageCode]
    : isWindowsSignatureCheckUnavailableFailure(rawText) ||
        isWindowsSignatureMismatchFailure(rawText) ||
        /code signature|not signed by/.test(normalized)
      ? 'signature_check_blocked'
      : PERMISSION_CODE_RE.test(code) || PERMISSION_RE.test(normalized)
        ? 'noexec_or_permission'
        : 'unclassified_install_error'
}

export type TrackUpdaterOutcomeInput = {
  outcome: AppUpdateOutcome
  reason?: AppUpdateOutcomeReason
  packageType?: LinuxPackageType
  userInitiated?: boolean
  trigger?: AppUpdateTrigger
}

function buildPayload(input: TrackUpdaterOutcomeInput, linuxPackageType?: LinuxPackageType) {
  const pkg = linuxPackageType ? mapLinuxPackageTypeTelemetry(linuxPackageType) : undefined
  return {
    outcome: input.outcome,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(typeof input.userInitiated === 'boolean' ? { user_initiated: input.userInitiated } : {}),
    ...(input.trigger ? { trigger: input.trigger } : {}),
    ...(pkg ? { package_type: pkg } : {}),
    ...(pkg === 'deb' || pkg === 'rpm' ? { repo_configured: false } : {})
  }
}

/** Emits a low-volume, strictly schema-validated app_update_outcome event when telemetry is enabled. */
export function trackUpdaterOutcome(input: TrackUpdaterOutcomeInput): void {
  if (!isTelemetryEnabled()) {
    return
  }
  const resolved =
    process.platform === 'linux' ? (input.packageType ?? getCachedLinuxPackageType()) : null
  if (resolved !== undefined) {
    track('app_update_outcome', buildPayload(input, resolved ?? undefined))
    return
  }
  void readLinuxPackageType().then((packageType) => {
    if (isTelemetryEnabled()) {
      track('app_update_outcome', buildPayload(input, packageType))
    }
  })
}

export function trackLinuxPackageDownloadedOutcome(status: UpdateStatus): void {
  if (status.state !== 'error') {
    return
  }
  if (status.recovery?.kind === 'linux-package-install') {
    trackUpdaterOutcome({
      outcome: 'manual_handoff',
      reason: 'downloaded_manual_card',
      packageType: status.recovery.packageType
    })
  } else if (status.messageCode === 'linuxPackageMarkerUnusable') {
    trackUpdaterOutcome({
      outcome: 'download_failed',
      reason: 'marker_unusable',
      packageType: 'unusable'
    })
  } else if (status.messageCode === 'linuxPackageMetadataUnusable') {
    trackUpdaterOutcome({ outcome: 'download_failed', reason: 'metadata_unusable' })
  }
}

export function trackInstallOutcome(
  outcome: 'install_started' | 'install_failed',
  trigger: UpdateInstallTrigger,
  opts?: {
    reason?: AppUpdateOutcomeReason
    error?: unknown
    status?: UpdateStatus
    packageType?: LinuxPackageType
  }
): void {
  const errStatus = opts?.status?.state === 'error' ? opts.status : null
  const reason =
    outcome === 'install_failed'
      ? (opts?.reason ??
        classifyUpdaterInstallFailure({
          error: opts?.error,
          messageCode: errStatus?.messageCode,
          installBlockReason: errStatus?.installBlock?.reason
        }))
      : undefined
  const pkg = opts?.packageType ?? (reason === 'marker_unusable' ? 'unusable' : undefined)
  trackUpdaterOutcome({
    outcome,
    reason,
    trigger: INSTALL_TRIGGER_MAP[trigger],
    ...(process.platform === 'linux' && pkg ? { packageType: pkg } : {})
  })
}
