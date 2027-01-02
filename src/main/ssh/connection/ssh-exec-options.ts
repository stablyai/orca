export type SshExecOptions = {
  wrapCommand?: boolean
  /** Compression is execCommand-only: it can retry plain when hosts lack base64/gzip; direct exec cannot. */
  compressCommand?: boolean
  /** execCommand-only: a long closed-stdin POSIX command rides stdin instead of the exec request. */
  commandOverStdin?: boolean
  /** The hang of the first try in a reused shell: runs in its own process, if the host still runs. */
  secondTryOf?: Error
  /** System SSH: run over Orca's shared login or fail at once; never sign in again. */
  sharedLoginOnly?: boolean
  signal?: AbortSignal
}

export function createSshOperationAbortError(): Error & { name: string } {
  const error = new Error('SSH operation was cancelled')
  error.name = 'AbortError'
  return error
}
