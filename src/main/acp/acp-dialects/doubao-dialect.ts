import type { AcpDialect } from './acp-dialect'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'

const DOUBAO_AUTH_PATTERN =
  /login_required|doubao login|not signed in|authentication required|unauthorized|请.*登录/i

const DOUBAO_SESSION_LOST_PATTERN = /session not found|unknown session|session.*does not exist/i

const DOUBAO_MODE_BUSY_PATTERN =
  /busy|configuring|in progress|already running|cannot change.*during/i

const DOUBAO_ERROR_PREFIX = /^(?:Internal error:\s*)?(?:Invalid params:\s*)?/i

function doubaoErrorMessage(error: AcpAgentError): string {
  return [error.message, acpErrorDataWords(error.data)].filter(Boolean).join(': ')
}

function doubaoErrorReason(data: unknown): string | undefined {
  return typeof data === 'object' &&
    data !== null &&
    'reason' in data &&
    typeof data.reason === 'string'
    ? data.reason
    : undefined
}

export const DOUBAO_ACP_DIALECT: AcpDialect = {
  // Doubao CLI 2.39+ exposes permission modes via `_permissions` without `category: 'mode'`.
  permissionConfig: { defaultId: '_permissions' },
  // Doubao ACP accepts `text` and `resource_link` prompt blocks; image blocks fail with Invalid params.
  linksFileMentions: true,
  dropsPromptImages: true,
  authenticationRequired: (error) =>
    error.code === -32000 || DOUBAO_AUTH_PATTERN.test(doubaoErrorMessage(error)),
  sessionInOtherFolder: (error) =>
    /belongs to a different working directory/i.test(doubaoErrorMessage(error)),
  reopenRefusedKeepSession: (error) => doubaoErrorReason(error.data) === 'session_already_open',
  sessionLost: (error) =>
    error.code === -32002 || DOUBAO_SESSION_LOST_PATTERN.test(doubaoErrorMessage(error)),
  modeChangeBusy: (error) => {
    const reason = doubaoErrorReason(error.data)
    if (reason === 'session_already_open') {
      return false
    }
    return error.code === -32901 || DOUBAO_MODE_BUSY_PATTERN.test(doubaoErrorMessage(error))
  },
  promptErrorDetail: (error) => {
    const cleaned = doubaoErrorMessage(error).replace(DOUBAO_ERROR_PREFIX, '').trim()
    return cleaned || undefined
  }
}
