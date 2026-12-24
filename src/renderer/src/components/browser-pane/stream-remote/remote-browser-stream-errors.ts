import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  RELAYED_BROWSER_PAGE_NO_WINDOW_CODE,
  RELAYED_BROWSER_PAGE_NOT_OPENED_CODE
} from '../../../../../shared/remote-runtime/relay/relayed-browser-page-refusal'
import {
  relayedBrowserPageNoWindowNotice,
  relayedBrowserPageNotOpenedNotice,
  remoteBrowserConnectionLostNotice,
  remoteBrowserStreamLostNotice,
  remoteBrowserStreamRestartFailedNotice,
  remoteBrowserStreamUnsupportedNotice,
  remoteBrowserStreamUnreachableNotice,
  remoteBrowserServiceUnavailableNotice
} from './remote-browser-stream-status'

// Why: a missing capability never appears mid-connection; tagged so a reworded message can't restore infinite retry.
const REMOTE_BROWSER_STREAM_UNSUPPORTED = 'remote_browser_stream_unsupported'

// Why: host says the anchor itself is gone (runtime RPC error codes); retrying can't restore it.
// selector_not_found is deliberately excluded: a slow 1s-TTL worktree scan can emit it transiently.
const REMOTE_BROWSER_STREAM_TARGET_GONE_CODES: ReadonlySet<string> = new Set([
  'worktree_not_found_on_server',
  'repo_not_found',
  'capability_unsupported'
])

// Why: host refused access; retrying cannot grant permission and masking it as unreachable hides the refusal.
const REMOTE_BROWSER_STREAM_REFUSED_CODES: ReadonlySet<string> = new Set(['forbidden'])

const REMOTE_BROWSER_PAGE_MISSING_CODES: ReadonlySet<string> = new Set([
  'browser_tab_not_found',
  'browser_no_tab'
])

export function remoteBrowserStreamUnsupportedError(): Error {
  return Object.assign(new Error(remoteBrowserStreamUnsupportedNotice()), {
    code: REMOTE_BROWSER_STREAM_UNSUPPORTED
  })
}

function readErrorCode(error: unknown): string | null {
  if (error instanceof RuntimeRpcCallError) {
    return error.code
  }
  if (!error || typeof error !== 'object' || !('code' in error)) {
    return null
  }
  const code = error.code
  return typeof code === 'string' ? code : null
}

export function isRemoteBrowserPageMissingCode(code: unknown): boolean {
  return typeof code === 'string' && REMOTE_BROWSER_PAGE_MISSING_CODES.has(code)
}

export function isRemoteBrowserPageMissingError(error: unknown): boolean {
  return isRemoteBrowserPageMissingCode(readErrorCode(error))
}

// The input landed and opened a page dialog, which the stream shows; its agent instructions are not for a person.
export function isRemoteBrowserInputOpenedDialogError(error: unknown): boolean {
  return readErrorCode(error) === 'browser_dialog_opened'
}

function readErrorMessage(error: unknown): string | null {
  if (error instanceof Error && error.message.length > 0) {
    return error.message
  }
  if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof error.message === 'string' &&
    error.message.length > 0
  ) {
    return error.message
  }
  return null
}

// Stop automatic retry only for proven permanent failures; unclassified failures retain bounded recovery.
export function isPermanentRemoteBrowserStreamFailure(error: unknown): boolean {
  const code = readErrorCode(error)
  if (code === null) {
    return false
  }
  return (
    code === REMOTE_BROWSER_STREAM_UNSUPPORTED ||
    REMOTE_BROWSER_STREAM_TARGET_GONE_CODES.has(code) ||
    REMOTE_BROWSER_STREAM_REFUSED_CODES.has(code)
  )
}

export type RemoteBrowserStreamFailure = {
  message: string
  /** False once the failure is proven unrecoverable on this connection. */
  shouldRetry: boolean
  transport?: boolean
  /** Whether the raw error is worth logging — true only when the pane replaced the message. */
  logRawError: boolean
}

// Why: a classified permanent failure keeps its own specific message; others get a pane-authored notice and the raw error is logged. Whether to offer reconnect is decided by status, not here.
export function resolveRemoteBrowserStreamFailure(
  error: unknown,
  phase: 'opening' | 'restart' = 'restart'
): RemoteBrowserStreamFailure {
  const code = readErrorCode(error)
  if (code === BROWSER_UNAVAILABLE_ERROR_CODE || code === 'browser_timeout') {
    const detail = error instanceof RuntimeRpcCallError ? error.response.error : error
    const data = detail && typeof detail === 'object' && 'data' in detail ? detail.data : null
    const reason = data && typeof data === 'object' && 'reason' in data ? data.reason : null
    const setup = code === BROWSER_UNAVAILABLE_ERROR_CODE && reason === 'unconfigured'
    return {
      message: setup
        ? remoteBrowserServiceUnavailableNotice()
        : remoteBrowserConnectionLostNotice(),
      shouldRetry: !setup,
      transport: code === 'browser_timeout' || reason === 'transport',
      logRawError: true
    }
  }
  if (
    code === RELAYED_BROWSER_PAGE_NO_WINDOW_CODE ||
    code === RELAYED_BROWSER_PAGE_NOT_OPENED_CODE
  ) {
    return {
      message:
        code === RELAYED_BROWSER_PAGE_NO_WINDOW_CODE
          ? relayedBrowserPageNoWindowNotice()
          : relayedBrowserPageNotOpenedNotice(),
      shouldRetry: true,
      logRawError: true
    }
  }
  if (isPermanentRemoteBrowserStreamFailure(error)) {
    return {
      message: readErrorMessage(error) ?? remoteBrowserStreamRestartFailedNotice(),
      shouldRetry: false,
      logRawError: false
    }
  }
  return {
    message:
      phase === 'opening'
        ? remoteBrowserStreamUnreachableNotice()
        : remoteBrowserStreamLostNotice(),
    shouldRetry: code === 'browser_error' || !code?.startsWith('browser_'),
    transport: isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error)),
    logRawError: true
  }
}
