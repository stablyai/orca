import { runtimeTerminalErrorMessage } from '@/runtime/hosted-terminals/streams/runtime-terminal-error-message'
import { isPairingRefusedError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { isServerTooOldError } from '@/runtime/rpc/compatibility/runtime-protocol-compat'
import { isRuntimeEnvironmentPairingChangedError } from '@/runtime/rpc/environment-revisions/runtime-environment-pairing-refresh'
import {
  isRecoverableRemoteRuntimeConnectionError,
  isRuntimeRpcQueueOverloadError,
  toRemoteRuntimeClientErrorLike
} from '#shared/remote-runtime/remote-runtime-client-error-classification'
import { hasRuntimeRpcErrorCode } from '#shared/remote-runtime/rpc/runtime-rpc-error-code'
import { isSshSignInPendingTerminalError } from '../../../errors/terminal-ssh-sign-in-error'

export function isRemoteTerminalStaleMessage(message: string): boolean {
  return message.includes('terminal_handle_stale')
}

export function isRemoteTerminalGoneMessage(message: string): boolean {
  return (
    message.includes('terminal_exited') ||
    message.includes('terminal_gone') ||
    message.toLocaleLowerCase('en-US').includes('explicitly killed')
  )
}

/** Asking again changes nothing until the user pairs again or updates the server; the pane's card says so. */
export function isHostRefusalError(error: unknown): boolean {
  return isPairingRefusedError(error) || isServerTooOldError(error)
}

export function isMissingHostSurfaceError(error: unknown): boolean {
  const message = runtimeTerminalErrorMessage(error)
  return message.includes('tab_not_found') || message.includes('terminal_not_found')
}

// Contact loss, backpressure, new handles and pending sign-in remain resolvable; preserve retries for post-sign-in revival (#31942).
export function isRetryableUnboundAttachError(error: unknown): boolean {
  const clientError = toRemoteRuntimeClientErrorLike(error)
  return (
    isSshSignInPendingTerminalError(runtimeTerminalErrorMessage(error)) ||
    isRecoverableRemoteRuntimeConnectionError(clientError) ||
    isRuntimeRpcQueueOverloadError(clientError) ||
    isRemoteTerminalStaleMessage(runtimeTerminalErrorMessage(error))
  )
}

/** A host refusal, or a server the user disconnected: retrying cannot help until the user acts. */
export function isRefusedUntilUserReconnects(error: unknown): boolean {
  return isHostRefusalError(error) || hasRuntimeRpcErrorCode(error, 'runtime_manually_disconnected')
}

// Stale pairing is refused before host dispatch; retry the binding on refreshed pairing without treating the terminal as changed.
export function isRecoverablePaneBindingError(error: unknown): boolean {
  return (
    isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error)) ||
    isRuntimeEnvironmentPairingChangedError(error)
  )
}
