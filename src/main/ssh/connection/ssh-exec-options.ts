import type { SystemSshCredentialWait } from '../system-transport/system-ssh-askpass'

export type SshExecLoginOptions = {
  /** Keep secondary system SSH commands from opening credential prompts. */
  nonInteractive?: boolean
  /** A local owner can account for prompts while preparing a browser route. */
  credentialWait?: SystemSshCredentialWait
}

export type SshExecOptions = SshExecLoginOptions & {
  wrapCommand?: boolean
  /** Compression is execCommand-only: it can retry plain when hosts lack base64/gzip; direct exec cannot. */
  compressCommand?: boolean
  /** execCommand-only: a long closed-stdin POSIX command rides stdin instead of the exec request. */
  commandOverStdin?: boolean
  signal?: AbortSignal
}

export function createSshOperationAbortError(): Error & { name: string } {
  const error = new Error('SSH operation was cancelled')
  error.name = 'AbortError'
  return error
}
