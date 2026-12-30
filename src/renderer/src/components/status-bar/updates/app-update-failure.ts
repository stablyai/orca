import { updaterMessageText } from '@/app-shell/updates/updater-message-copy'
import { isHttp2ProtocolError } from '@/components/maintenance/update-card/update-card-visibility'
import type { AppState } from '@/store/types'
import {
  isWindowsSignatureCheckUnavailableFailure,
  isWindowsSignatureMismatchFailure
} from '#shared/updater/updater-windows-signature-check'

export type AppUpdateFailure = Readonly<
  {
    detail: string
    /** The published failure itself; a later one is another object even when it reads the same. */
    source: object
  } & ({ phase: 'download'; version: string } | { phase: 'install'; version: string | null })
>

/** Null when nothing failed, or when the update card holds the failure's own remedy. */
export function appUpdateFailure(
  status: AppState['updateStatus'],
  installFailure: AppState['updateInstallFailure']
): AppUpdateFailure | null {
  if (
    status.requiredByTeam ||
    status.requiredByOrca ||
    status.installOnQuit ||
    status.source === 'local'
  ) {
    return null
  }
  if (status.state === 'downloaded') {
    const { version } = status
    return installFailure && !status.installing
      ? { phase: 'install', version, detail: installFailure.message, source: installFailure }
      : null
  }
  if (
    status.state !== 'error' ||
    status.installBlock ||
    status.recovery ||
    status.retryable === false ||
    status.messageCode === 'teamUpdatePolicy'
  ) {
    return null
  }
  const failure = { detail: updaterMessageText(status), source: status }
  if (status.retryAction === 'install') {
    return { phase: 'install', version: status.version ?? null, ...failure }
  }
  return status.failurePhase === 'download' &&
    status.version &&
    !isHttp2ProtocolError(status.message) &&
    !isWindowsSignatureMismatchFailure(status.message) &&
    !isWindowsSignatureCheckUnavailableFailure(status.message)
    ? { phase: 'download', version: status.version, ...failure }
    : null
}
