import { compactIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isWslDistroNotRunningRefusal } from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { errorMessage } from '../../../../../../shared/errors/error-message'

/**
 * The picker's message for a failed branch read. A stopped (or unverifiable) WSL distro says so in
 * the gate's own words, which name the distro and the remedy; anything else gets `fallback`.
 */
export function branchPickerReadError(error: unknown, fallback: string): string {
  if (!isWslDistroNotRunningRefusal(error)) {
    return fallback
  }
  const message = errorMessage(error)
  return compactIpcErrorMessage(message) ?? fallback
}
