import { isTelemetryEnabled, track } from './client'
import { mapLinuxPackageTypeTelemetry } from './linux-platform-props'
import {
  getCachedLinuxPackageType,
  readLinuxPackageType,
  type LinuxPackageType
} from '../updater/linux-package/linux-update-package-type'
import { ReleaseFeedPreflightError } from '../updater/lifecycle/updater-state'
import {
  isGitHubReleaseTransitionFailure,
  isMissingUpdateManifestFailure,
  isReleaseAssetsPublishingFailure
} from '../updater/releases/updater-fallback'
import type { LinuxPackageRecoveryUnavailableReason } from '../updater/linux-package/linux-package-update-recovery'
import type { UpdateStatus } from '../../shared/updater/update-status-types'
import {
  isWindowsSignatureCheckUnavailableFailure,
  isWindowsSignatureMismatchFailure
} from '../../shared/updater/updater-windows-signature-check'
import type {
  AppUpdateOutcome,
  AppUpdateOutcomeReason,
  AppUpdateTrigger
} from '../../shared/telemetry/schemas/telemetry-updater-event-schemas'

const CODED_CHECK: Record<string, AppUpdateOutcomeReason> = {
  teamUpdatePolicy: 'team_policy',
  releaseNotReady: 'release_not_ready',
  updateServerUnreachable: 'network_unreachable',
  releaseListUnreadable: 'manifest_invalid',
  releaseListFailed: 'http_status',
  releaseRepoNotFound: 'http_status'
}
const RECOVERY_REASONS: Record<LinuxPackageRecoveryUnavailableReason, AppUpdateOutcomeReason> = {
  missing: 'missing',
  'not-regular': 'not_regular',
  'hash-mismatch': 'hash_mismatch',
  'read-failed': 'read_failed',
  'no-sudo': 'no_sudo',
  'no-package-manager': 'no_package_manager',
  'invalid-package-path': 'invalid_package_path'
}
const NET =
  /\b(?:enotfound|econnrefused|econnreset|econnaborted|enetunreach|ehostunreach|epipe|eai_again)\b|err_(?:internet_disconnected|name_not_resolved|connection_|network_|timed_out|proxy_connection_failed|address_unreachable|content_length_mismatch|incomplete_chunked_encoding)|net::err_failed|socket hang up/
const get = (v: unknown, k: string): unknown =>
  v && typeof v === 'object' ? Reflect.get(v, k) : undefined

export const mapLinuxPackageRecoveryUnavailableReason = (
  r: LinuxPackageRecoveryUnavailableReason
): AppUpdateOutcomeReason => RECOVERY_REASONS[r]

function classifyError(
  stage: 'check' | 'download' | 'install',
  message?: string,
  error?: unknown
): AppUpdateOutcomeReason {
  if (stage === 'check' && error instanceof ReleaseFeedPreflightError) {
    return (
      error.cause ??
      (error.reason === 'release-not-ready' ? 'release_not_ready' : 'release_unavailable')
    )
  }
  const raw =
    `${message ?? ''} ${error instanceof Error ? error.message : typeof error === 'string' ? error : ''}`.trim()
  if (stage !== 'check' && isWindowsSignatureMismatchFailure(raw)) {
    return 'signature_mismatch'
  }
  if (stage !== 'check' && isWindowsSignatureCheckUnavailableFailure(raw)) {
    return 'signature_check_blocked'
  }
  const code = get(error, 'code')
  const hay =
    `${typeof code === 'string' ? code : ''} ${error instanceof Error ? error.name : ''} ${raw}`.toLowerCase()
  const has = (re: RegExp) => re.test(hay)
  if (stage === 'install') {
    return has(
      /\b(?:eacces|eperm|erofs|noexec)\b|permission denied|operation not permitted|read-only file system/
    )
      ? 'noexec_or_permission'
      : 'unclassified_install_error'
  }
  const s = get(error, 'statusCode')
  const http =
    (typeof s === 'number' && s >= 400 && s < 600) ||
    has(
      /\bhttp\s+[45]\d{2}\b|\bstatus\s*(?:code)?\s*:?\s*[45]\d{2}\b|\b(?:403|404|500|502|503|504)\b/
    )
  if (stage === 'download') {
    return has(/sha512|sha256|checksum|hash mismatch|integrity/)
      ? 'checksum_mismatch'
      : has(/enospc|no space left|disk full/)
        ? 'disk_space'
        : http || has(/\b(?:407|429)\b/)
          ? 'http_status'
          : has(/etimedout|timed[_ ]out/) || has(NET)
            ? 'network_interrupted'
            : 'unclassified_download_error'
  }
  const c = String(get(get(error, 'coded'), 'messageCode') ?? '')
  return c.startsWith('rateLimited') || s === 429 || has(/rate limit|x-ratelimit|\b429\b/)
    ? 'rate_limited'
    : c in CODED_CHECK
      ? CODED_CHECK[c]
      : s === 407 || has(/err_proxy_auth_requested|proxy authentication|\b407\b/)
        ? 'proxy_auth'
        : has(/etimedout|timeouterror|timed[_ ]out|timeout/)
          ? 'timeout'
          : has(NET)
            ? 'network_unreachable'
            : isReleaseAssetsPublishingFailure(raw) ||
                isGitHubReleaseTransitionFailure(hay) ||
                isMissingUpdateManifestFailure(raw)
              ? 'release_not_ready'
              : has(/yaml|invalid manifest|cannot parse|malformed/)
                ? 'manifest_invalid'
                : http
                  ? 'http_status'
                  : 'unclassified_check_error'
}

export const classifyUpdaterCheckFailure = (m?: string, e?: unknown) => classifyError('check', m, e)
export const classifyUpdaterDownloadFailure = (m?: string, e?: unknown) =>
  classifyError('download', m, e)
export const classifyUpdaterInstallFailure = (e?: unknown) => classifyError('install', undefined, e)

export function trackUpdaterOutcome(input: {
  outcome: AppUpdateOutcome
  reason?: AppUpdateOutcomeReason
  packageType?: LinuxPackageType
  userInitiated?: boolean
  trigger?: AppUpdateTrigger
}): void {
  if (!isTelemetryEnabled()) {
    return
  }
  const emit = (t?: LinuxPackageType) => {
    const pkg = t ? mapLinuxPackageTypeTelemetry(t) : undefined
    track('app_update_outcome', {
      outcome: input.outcome,
      ...(input.reason ? { reason: input.reason } : {}),
      ...(typeof input.userInitiated === 'boolean' ? { user_initiated: input.userInitiated } : {}),
      ...(input.trigger ? { trigger: input.trigger } : {}),
      ...(pkg ? { package_type: pkg } : {}),
      ...(pkg === 'deb' || pkg === 'rpm' ? { repo_configured: false } : {})
    })
  }
  const res =
    process.platform === 'linux' ? (input.packageType ?? getCachedLinuxPackageType()) : null
  if (res !== undefined) {
    emit(res ?? undefined)
  } else {
    void readLinuxPackageType().then((pkg) => isTelemetryEnabled() && emit(pkg))
  }
}

export function trackLinuxPackageDownloadedOutcome(
  next: UpdateStatus,
  cur: UpdateStatus,
  onSettled: (reason?: AppUpdateOutcomeReason, pkg?: LinuxPackageType) => void
): void {
  if (next.state !== 'error') {
    return
  }
  if (next.recovery?.kind === 'linux-package-install') {
    onSettled()
    if (cur.state !== 'error' || cur.recovery?.version !== next.recovery.version) {
      trackUpdaterOutcome({
        outcome: 'manual_handoff',
        reason: 'downloaded_manual_card',
        packageType: next.recovery.packageType
      })
    }
  } else if (next.messageCode === 'linuxPackageMarkerUnusable') {
    onSettled('marker_unusable', 'unusable')
  } else if (next.messageCode === 'linuxPackageMetadataUnusable') {
    onSettled('metadata_unusable')
  }
}
