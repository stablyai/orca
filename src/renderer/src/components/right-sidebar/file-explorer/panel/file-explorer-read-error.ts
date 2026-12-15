import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { wslDistroNotInstalledReadMessage } from '@/runtime/hosts/wsl/wsl-distro-missing-copy'
import { findWslDistroNotInstalledRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-installed-refusal'

/** Drops Electron's "Error invoking remote method" wrapper; an empty message stays empty (still a failed read). */
export function describeFileExplorerReadError(error: unknown): string {
  const message = extractIpcErrorMessage(
    error,
    error instanceof Error ? error.message : String(error)
  )
  // An uninstalled distro can't be started, so it gets its next steps, not "not running".
  const missingDistro = findWslDistroNotInstalledRefusal(message)
  return missingDistro ? wslDistroNotInstalledReadMessage(missingDistro) : message
}
