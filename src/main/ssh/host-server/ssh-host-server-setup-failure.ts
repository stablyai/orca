import type { SshManagedServerNodeDownloadBlocked } from '../../../shared/remote-runtime/ssh/ssh-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { isSftpSessionClosedError } from '../file-transfer/ssh-file-transfer-abort'
import { OrcadLaunchReadinessError } from '../../managed-server/activation/orcad-active-readiness'
import { nodeDownloadBlockedMirror } from '../../managed-server/install/node-download-blocked'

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
  const mirror = nodeDownloadBlockedMirror(failure)
  return {
    detail: errorMessage(failure),
    ...(failure instanceof OrcadLaunchReadinessError && failure.code ? { code: failure.code } : {}),
    ...(lostContact(failure) ? { contactLost: true as const } : {}),
    ...(mirror
      ? {
          nodeDownloadBlocked: {
            mirror,
            ...(nodeDownloadHostSkipped(failure) ? { hostDownloadSkipped: true as const } : {})
          }
        }
      : {})
  }
}

export function boundedDetail(text: string): string {
  return text.length > MAX_FAILURE_DETAIL_CHARS ? `…${text.slice(-MAX_FAILURE_DETAIL_CHARS)}` : text
}

// Reads the same wrapped NodeRuntimeUnreachableError node as nodeDownloadBlockedMirror without importing download code.
function nodeDownloadHostSkipped(failure: unknown, depth = 0): boolean {
  if (!(failure instanceof Error)) {
    return false
  }
  if (failure.name === 'NodeRuntimeUnreachableError') {
    return 'hostDownloadSkipped' in failure && failure.hostDownloadSkipped === true
  }
  return depth < 4 && nodeDownloadHostSkipped(failure.cause, depth + 1)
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
