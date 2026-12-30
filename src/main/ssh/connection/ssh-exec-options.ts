export type SshExecOptions = {
  wrapCommand?: boolean
  /** Compression is execCommand-only: it can retry plain when hosts lack base64/gzip; direct exec cannot. */
  compressCommand?: boolean
  /** execCommand-only: a long closed-stdin POSIX command rides stdin instead of the exec request. */
  commandOverStdin?: boolean
  /** Run in a process of its own, never in a shell the transport reuses (WSL). */
  ownProcess?: boolean
  signal?: AbortSignal
}

export function createSshOperationAbortError(): Error & { name: string } {
  const error = new Error('SSH operation was cancelled')
  error.name = 'AbortError'
  return error
}
