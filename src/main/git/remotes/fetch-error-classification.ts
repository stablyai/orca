import { isGitProxyDnsFailure } from '#shared/git/remotes/git-access-failure'
import { isExecKilledError } from '#shared/git/remotes/git-remote-error'

import { isMissingRemoteRefGitError } from '#shared/git/refs/git-missing-remote-ref'
import { errorMessage } from '#shared/errors/error-message'

// Keep durable review heads only after transport failures; auth, deleted refs, and stale RPC failures must surface.
const TRANSIENT_FETCH_ERROR_PATTERNS = [
  'timed out',
  'timeout',
  'operation was aborted',
  'network error',
  'network is unreachable',
  'could not resolve host',
  'temporary failure in name resolution',
  'connection refused',
  'no route to host',
  "couldn't connect to server",
  'could not connect to server',
  'connection reset',
  'connection closed',
  'early eof',
  'remote end hung up',
  'the requested url returned error: 5'
]

export function isTransientReviewHeadFetchError(error: unknown): boolean {
  if (isMissingRemoteRefGitError(error)) {
    return false
  }
  if (isExecKilledError(error)) {
    return true
  }
  const message = errorMessage(error)
  const normalized = message.toLowerCase()
  return (
    isGitProxyDnsFailure(message) ||
    TRANSIENT_FETCH_ERROR_PATTERNS.some((pattern) => normalized.includes(pattern))
  )
}
