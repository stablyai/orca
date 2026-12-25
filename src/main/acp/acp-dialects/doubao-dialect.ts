import type { AcpDialect } from './acp-dialect'
import { acpErrorDataWords, type AcpAgentError } from '../transport/acp-errors'

const DOUBAO_AUTH_PATTERN =
  /doubao login|login_required|login required|authentication required|unauthorized|not signed in/i

const DOUBAO_ERROR_PREFIX = /^(?:Internal error:\s*)?(?:Invalid params:\s*)?/i

const DOUBAO_SESSION_LOST = /session not found or has been deleted/i
const DOUBAO_OTHER_FOLDER = /belongs to a different working directory/i

function doubaoErrorData(error: AcpAgentError): Record<string, unknown> | null {
  return typeof error.data === 'object' && error.data !== null
    ? (error.data as Record<string, unknown>)
    : null
}

function doubaoErrorReason(error: AcpAgentError): string | undefined {
  const reason = doubaoErrorData(error)?.reason
  return typeof reason === 'string' && reason ? reason : undefined
}

function doubaoErrorMessage(error: AcpAgentError): string {
  const extra = acpErrorDataWords(error.data) ?? doubaoErrorReason(error)
  return extra && !error.message.includes(extra) ? `${error.message} (${extra})` : error.message
}

function doubaoErrorDetail(error: AcpAgentError): string {
  return doubaoErrorMessage(error).replace(DOUBAO_ERROR_PREFIX, '').trim()
}

function failedDoubaoMcpServer(error: AcpAgentError): string | undefined {
  const servers = doubaoErrorData(error)?.servers
  if (!Array.isArray(servers)) {
    return undefined
  }
  for (const server of servers) {
    if (
      typeof server === 'object' &&
      server !== null &&
      'state' in server &&
      server.state === 'FAILED' &&
      'name' in server &&
      typeof server.name === 'string' &&
      server.name.trim()
    ) {
      return server.name
    }
  }
  return undefined
}

export const DOUBAO_ACP_DIALECT: AcpDialect = {
  // Doubao registers its ask-user tool only when initialize advertises form elicitation.
  clientCapabilities: { elicitation: { form: {} } },
  // Its permission selector has id `_permissions` and no category; the id is the selector.
  permissionConfig: { category: '_permissions', defaultId: '_permissions' },
  authenticationRequired: (error) => DOUBAO_AUTH_PATTERN.test(doubaoErrorMessage(error)),
  sessionLost: (error, sessionId) =>
    DOUBAO_SESSION_LOST.test(error.message) ||
    (error.code === -32002 && doubaoErrorData(error)?.sessionId === sessionId),
  sessionInOtherFolder: (error) => error.code === -32602 && DOUBAO_OTHER_FOLDER.test(error.message),
  reopenRefusedKeepSession: (error) =>
    doubaoErrorReason(error) === 'session_already_open' ||
    /already open|already active/i.test(error.message),
  // -32901 with reason `session_busy` answers a config write while a turn runs.
  modeChangeBusy: (error) => error.code === -32901 && doubaoErrorReason(error) === 'session_busy',
  startupMcpServerFailure: failedDoubaoMcpServer,
  promptErrorDetail: (error) => doubaoErrorDetail(error) || undefined
}
