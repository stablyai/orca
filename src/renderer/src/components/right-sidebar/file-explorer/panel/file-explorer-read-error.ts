import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { wslDistroNotInstalledReadMessage } from '@/runtime/hosts/wsl/wsl-distro-missing-copy'
import { findWslDistroNotInstalledRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'
import { wslBridgeOfflineRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { errorMessage } from '../../../../../../shared/errors/error-message'

/** Drops Electron's "Error invoking remote method" wrapper; an empty message stays empty (still a failed read). */
export function describeFileExplorerReadError(error: unknown): string {
  // Kept with its code, which takes Retry away; useFileExplorerShownReadError translates it.
  if (wslBridgeOfflineRefusal(error)) {
    return errorMessage(error)
  }
  const message = extractIpcErrorMessage(error, errorMessage(error))
  // An uninstalled distro can't be started, so it gets its next steps, not "not running".
  const missingDistro = findWslDistroNotInstalledRefusal(message)
  return missingDistro ? wslDistroNotInstalledReadMessage(missingDistro) : message
}
