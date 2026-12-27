import {
  updaterCodedMessage,
  type UpdaterCodedMessage
} from '../../../shared/updater/updater-failure-copy'
import {
  isWindowsSignatureCheckUnavailableFailure,
  isWindowsSignatureMismatchFailure
} from '../../../shared/updater/updater-windows-signature-check'
import { sliceAtCodeUnitLimit } from '../../../shared/text/surrogate-safe-text-slice'
import { redactLinuxPackageInstallText } from '../linux-package/linux-package-install-diagnostic'
import { getTrackedLinuxPackageArtifact } from '../linux-package/linux-package-update-recovery'

const INSTALL_FAILURE_CAUSE_MAX_LENGTH = 200

/** Preserve the native failure cause, including Linux manual-install instructions, for local and remote clients. */
export function withInstallFailureCause(baseMessage: string, error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  // Sanitize even without a tracked artifact so home paths, usernames and terminal escapes cannot leak into recovery cards.
  const redacted =
    redactLinuxPackageInstallText(raw, getTrackedLinuxPackageArtifact()?.path ?? null) ?? ''
  const cause = sliceAtCodeUnitLimit(redacted, INSTALL_FAILURE_CAUSE_MAX_LENGTH)
  if (!cause || cause === 'Unknown error') {
    return baseMessage
  }
  // UpdateCard routes on this text; signature verdicts must not carry contradictory restart advice.
  if (
    isWindowsSignatureCheckUnavailableFailure(cause) ||
    isWindowsSignatureMismatchFailure(cause)
  ) {
    return cause
  }
  return `${baseMessage} (${cause})`
}

/** macOS quitting re-stages a Squirrel-rejected update; elsewhere restart is not known to help. */
export function getPreCommitInstallFailure(error: unknown): UpdaterCodedMessage {
  const base = updaterCodedMessage(
    process.platform === 'darwin' ? 'restartToInstallFailedMac' : 'installerStartFailed'
  )
  const message = withInstallFailureCause(base.message, error)
  // An appended native cause is no longer the coded sentence, so it stays the host's English.
  return message === base.message ? base : { message }
}
