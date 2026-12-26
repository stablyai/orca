import type { SshManagedServerNodeDownloadBlocked } from '../../../shared/remote-runtime/ssh/ssh-types'
import { isNodeDistMirrorAttempt } from '../../../shared/node-runtime/node-dist-mirror'
import { errorMessage } from '../../../shared/errors/error-message'
import { isSftpSessionClosedError } from '../file-transfer/ssh-file-transfer-abort'
import { OrcadLaunchReadinessError } from '../../managed-server/activation/orcad-active-readiness'

// Bounds a failure's detail; the host log tail inside it is already capped.
const MAX_FAILURE_DETAIL_CHARS = 16_000

export type SetupFailure = {
  detail: string
  /** The deferral code setup stopped on; thrown errors carry one only when the host proved the cause. */
  code?: string
  /** Contact was lost mid-setup: nothing proves the host failed, so it is never called a failure. */
  contactLost?: true
  nodeDownloadBlocked?: SshManagedServerNodeDownloadBlocked
}

export function setupFailure(failure: unknown): SetupFailure {
  return {
    detail: errorMessage(failure),
    ...(failure instanceof OrcadLaunchReadinessError && failure.code ? { code: failure.code } : {}),
    ...(lostContact(failure) ? { contactLost: true as const } : {}),
    ...nodeDownloadBlocked(failure)
  }
}

export function boundedDetail(text: string): string {
  return text.length > MAX_FAILURE_DETAIL_CHARS ? `…${text.slice(-MAX_FAILURE_DETAIL_CHARS)}` : text
}

// Inspect structured names through wrapped causes without importing download implementation.
function nodeDownloadBlocked(
  failure: unknown,
  depth = 0
): { nodeDownloadBlocked?: SshManagedServerNodeDownloadBlocked } {
  if (failure instanceof Error && failure.name === 'NodeRuntimeUnreachableError') {
    const mirror = 'mirror' in failure ? failure.mirror : undefined
    const hostDownloadSkipped =
      'hostDownloadSkipped' in failure && failure.hostDownloadSkipped === true
    return {
      nodeDownloadBlocked: {
        mirror: isNodeDistMirrorAttempt(mirror) ? mirror : 'tried',
        ...(hostDownloadSkipped ? { hostDownloadSkipped: true as const } : {})
      }
    }
  }
  return depth < 4 && failure instanceof Error ? nodeDownloadBlocked(failure.cause, depth + 1) : {}
}

// Only lost session/open contact qualifies; host busy/deadline replies are actual answers. Follow wrapped install causes.
function lostContact(failure: unknown, depth = 0): boolean {
  if (
    isSftpSessionClosedError(failure) ||
    (failure instanceof Error && failure.name === 'SshChannelOpenTimeoutError')
  ) {
    return true
  }
  return depth < 4 && failure instanceof Error && lostContact(failure.cause, depth + 1)
}
