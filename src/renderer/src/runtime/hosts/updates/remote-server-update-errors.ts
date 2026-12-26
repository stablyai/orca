import { translate } from '@/i18n/i18n'
import { updaterMessageText } from '@/app-shell/updates/updater-message-copy'
import { RemoteServerUpdaterStatusError } from '../../../../../shared/remote-runtime/host-updates/remote-server-updater-polling'
import { errorMessage } from '../../../../../shared/errors/error-message'

export function remoteServerUpdateErrorMessage(error: unknown): string {
  if (error instanceof RemoteServerUpdaterStatusError) {
    return updaterMessageText(error.status)
  }
  const message = errorMessage(error)
  switch (message) {
    case 'remote_update_manual_required':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.manualRequired',
        'This server must be updated manually through its service manager.'
      )
    case 'remote_update_not_available':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.notAvailable',
        'The server no longer reports an available update. Check again.'
      )
    case 'remote_update_not_downloaded':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.notDownloaded',
        'The server update has not finished downloading.'
      )
    case 'method_not_found':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.legacyServer',
        'Update this server manually once to enable remote updates.'
      )
    case 'remote_update_updater_timeout':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.updaterTimeout',
        'Timed out waiting for the server updater.'
      )
    case 'remote_update_requested_version_unavailable':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.requestedVersionUnavailable',
        'The server updater did not offer the requested Orca version.'
      )
    case 'remote_update_status_unavailable':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.updateUnavailable',
        'The server did not report an available update.'
      )
    case 'remote_update_download_incomplete':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.downloadIncomplete',
        'The server update did not finish downloading.'
      )
    case 'remote_update_reconnect_timeout':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.reconnectTimeout',
        'The server did not reconnect on the updated version.'
      )
    case 'remote_update_policy_blocked':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.policyBlocked',
        'This server update is not allowed by your current update policy.'
      )
    case 'remote_update_server_policy_blocked':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.serverPolicyBlocked',
        'This server’s administrator policy does not allow this update.'
      )
    case 'remote_update_version_mismatch':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.versionMismatch',
        'The downloaded server update changed before installation. Check again before retrying.'
      )
    case 'remote_update_runtime_changed':
      return translate(
        'auto.runtime.remoteServerUpdateErrors.runtimeChanged',
        'This server restarted since it was checked. Check again before retrying.'
      )
    default:
      return message
  }
}
