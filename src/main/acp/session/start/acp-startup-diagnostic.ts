import {
  agentSessionFailureFact,
  MAX_PROVIDER_DIAGNOSTIC_CHARS,
  providerDiagnostic,
  providerDiagnosticOf,
  withProviderDiagnostic
} from '../../../../shared/agent-session/failures/agent-session-failure'
import { redactString, redactValue } from '../../../../shared/observability/redactor'
import type { AcpDialect } from '../../acp-dialects/acp-dialect'
import type { AcpStructuredConnection } from '../../process/acp-structured-connection'
import { AcpAgentError, acpErrorDataWords } from '../../transport/acp-errors'
import { acpAuthenticationRequired, acpPromptErrorDetail } from '../../turns/acp-prompt-failure'
import { withProviderFailedMcpServer } from '../../../provider-process/provider-failed-mcp-server'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'

/** Keep the rejection's type and retry meaning; diagnostics belong to the existing Details. */
export function withAcpStartupDiagnostic(
  error: unknown,
  connection: Pick<AcpStructuredConnection, 'stderrTail'>,
  dialect: AcpDialect
): void {
  if (!(error instanceof AcpAgentError) || acpAuthenticationRequired(dialect, error)) {
    return
  }
  const failedMcpServer = dialect.startupMcpServerFailure?.(error)
  if (failedMcpServer) {
    withProviderFailedMcpServer(error, failedMcpServer)
  }
  if (providerDiagnosticOf(error)) {
    return
  }
  let words = acpPromptErrorDetail(dialect, error)
  if (error.data != null && acpErrorDataWords(error.data) === undefined) {
    try {
      words =
        dialect.promptErrorDetail?.(error) ??
        [words, JSON.stringify(redactValue(error.data))].filter(Boolean).join('\n')
    } catch {
      // Diagnostic formatting must never replace the agent's rejection.
    }
  }
  const rpc = redactString(words).trim()
  const stderr = redactString(connection.stderrTail()).trim()
  const limit = MAX_PROVIDER_DIAGNOSTIC_CHARS
  const reply = rpc.slice(0, stderr ? Math.floor(limit / 2) : limit)
  const tail = stderr.slice(-(limit - (reply ? reply.length + 1 : 0)))
  withProviderDiagnostic(error, providerDiagnostic([reply, tail].filter(Boolean).join('\n'), 'log'))
}

/** Keep a refused reopen's session, but show DSH's own reason and next step instead of generic copy. */
export function acpReopenRefusedFailure(
  error: AcpAgentError,
  dialect: AcpDialect
): AgentSessionStartFailure {
  const detail = dialect.reopenRefusedUserDetail?.(error)
  return new AgentSessionStartFailure(
    error,
    'never',
    detail
      ? agentSessionFailureFact('providerRejected', {
          detail: providerDiagnostic(detail, 'person')
        })
      : undefined
  )
}
