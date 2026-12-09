import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import { providerExitStatusText } from '../../provider-process/provider-process-exit-status'
import { STDERR_TAIL_MAX_CHARS } from '../../provider-process/managed-provider-process'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionAcquisitionRefusal } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { ClaudeControlRequestError } from './claude-agent-sdk-control-requests'
import { redactProviderSecrets } from '../../../shared/bots/bot-provider-errors'

// Claude Code's own startup refusal: as root it exits before initialize rather than skip permissions.
const CLAUDE_ROOT_FULL_ACCESS_REFUSAL = /--dangerously-skip-permissions cannot be used with root/
const CLAUDE_MISSING_CONVERSATION =
  /^No conversation found with session ID: [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\s*$/im
// `claude --resume <id>` while a `claude --bg` job holds the session; the job ID is optional.
const CLAUDE_BACKGROUND_SESSION_OWNED =
  /^(?:Error: )?That session is running in the background(?: \([\w-]+\))?\./m

/** Claude Code's typed startup refusals, from its stderr or a startup result's `errors`. */
function claudeStartupRefusalReason(detail: string) {
  return CLAUDE_ROOT_FULL_ACCESS_REFUSAL.test(detail)
    ? 'fullAccessAsRoot'
    : CLAUDE_MISSING_CONVERSATION.test(detail)
      ? 'savedConversationMissing'
      : CLAUDE_BACKGROUND_SESSION_OWNED.test(detail)
        ? 'claudeBackgroundSessionOwned'
        : null
}

/** A startup failure Claude reported as a result: it proves no exit, so only a typed refusal is final. */
export function claudeStartupResultError(
  message: Record<string, unknown>,
  secrets: readonly string[] = []
): Error {
  const errors = Array.isArray(message.errors)
    ? message.errors.filter((entry): entry is string => typeof entry === 'string').join('\n')
    : ''
  const rawDetail = errors.trim() || (typeof message.result === 'string' ? message.result : '')
  const diagnostic = providerDiagnostic(redactProviderSecrets(rawDetail, secrets), 'log')
  const text = `claude reported a startup failure${diagnostic ? `: ${diagnostic.text}` : ''}`
  const reason = claudeStartupRefusalReason(errors)
  return withProviderDiagnostic(
    reason
      ? new AgentSessionAcquisitionRefusal(text, reason)
      : new ClaudeControlRequestError('startup', text),
    diagnostic
  )
}

export function claudeStreamJsonExitError(
  stderrTail: string,
  status: ProviderProcessExit | null,
  cause?: Error,
  secrets: readonly string[] = []
): Error {
  // A full tail starts mid-line; drop that fragment so the first line shown is whole.
  const rawDetail = (
    stderrTail.length >= STDERR_TAIL_MAX_CHARS
      ? stderrTail.slice(stderrTail.indexOf('\n') + 1)
      : stderrTail
  ).trim()
  const detail = redactProviderSecrets(rawDetail, secrets)
  // Retain exit status and stderr through wrappers for refused-start diagnostics.
  const how = providerExitStatusText(status)
  const message = `claude stream-json exited${how ? ` ${how}` : ''}${detail ? `: ${detail}` : ''}`
  const diagnostic = providerDiagnostic([how, detail].filter(Boolean).join('\n'), 'log')
  // The typed refusal replaces this error in failure facts, so it carries the diagnostic too.
  const refusalReason = claudeStartupRefusalReason(detail)
  const refusal = refusalReason
    ? withProviderDiagnostic(
        Object.assign(
          new AgentSessionAcquisitionRefusal(message, refusalReason),
          cause ? { cause } : {}
        ),
        diagnostic
      )
    : undefined
  const inner = refusal ?? cause
  return withProviderDiagnostic(
    inner ? new Error(message, { cause: inner }) : new Error(message),
    diagnostic
  )
}
