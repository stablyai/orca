import {
  DaemonConnectTimeoutError,
  readDaemonConnectionErrorCode
} from '../../protocol/daemon-connection-error'
import { DaemonConnectionLostError, isDaemonEndpointGoneError } from '../../protocol/daemon-errors'

/** Match the server's unknown-request reply; transient errors do not prove a missing capability. */
export function isUnknownRequestTypeError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('Unknown request type')
}

/** Whether to start a new daemon and retry the request there. */
export function isDaemonGoneError(err: unknown): boolean {
  const code = readDaemonConnectionErrorCode(err)
  return (
    err instanceof DaemonConnectionLostError ||
    err instanceof DaemonConnectTimeoutError ||
    (err instanceof Error && isDaemonEndpointGoneError(err)) ||
    code === 'hello_timeout' ||
    code === 'daemon_unavailable' ||
    code === 'endpoint_lost'
  )
}

export function isMissingWindowsNamedPipeError(err: unknown): boolean {
  if (process.platform !== 'win32' || !(err instanceof Error)) {
    return false
  }
  const errno = err as NodeJS.ErrnoException
  return errno.code === 'ENOENT' && errno.syscall === 'connect'
}
