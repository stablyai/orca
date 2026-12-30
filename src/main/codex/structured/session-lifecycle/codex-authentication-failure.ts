import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import type { AgentSessionAccountKind } from '#shared/agent-session/failures/agent-session-availability'
import {
  readCodexErrorAdditionalDetails,
  readCodexErrorInfo,
  readCodexErrorMessage
} from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'

const MAX_ERROR_LENGTH = 8192
const HTTP_ERROR_KINDS = [
  'httpConnectionFailed',
  'responseStreamConnectionFailed',
  'responseStreamDisconnected',
  'responseTooManyFailedAttempts'
]

// Unwrap Codex's HTTP error first. Only the provider's message can establish a client refusal.
function rejectsClient(message: string | null): boolean {
  if (!message || message.length > MAX_ERROR_LENGTH) {
    return false
  }
  const reason = message
    .trim()
    .replace(
      /^unexpected status (?:400 Bad Request|401 Unauthorized|403 Forbidden): (.+), url: https?:\/\/\S+$/is,
      '$1'
    )
    .trim()
  let detail: unknown = reason
  if (reason.startsWith('{')) {
    try {
      detail = readRecord(readRecord(JSON.parse(reason)).error).message
    } catch {
      return false
    }
  }
  return (
    typeof detail === 'string' &&
    /^(?:(?:(?:current|this) )?client is not supported|unsupported client(?:: orca_desktop)?)\.?$/i.test(
      detail.trim()
    )
  )
}

/** An explicit client refusal takes precedence over an otherwise actionable 401. */
export function codexAccessFailure(payload: unknown, account?: AgentSessionAccountKind) {
  const info = readCodexErrorInfo(payload)
  const message = readCodexErrorMessage(payload)
  const additional = readCodexErrorAdditionalDetails(payload)
  const genericMessage =
    !message ||
    (message.length <= MAX_ERROR_LENGTH && /^(?:unauthorized|forbidden)?$/i.test(message.trim()))
  if (
    (!info ||
      info.error === 'other' ||
      info.error === 'unauthorized' ||
      HTTP_ERROR_KINDS.includes(info.error)) &&
    (info?.status === undefined ||
      info.status === null ||
      info.status === 400 ||
      info.status === 401 ||
      info.status === 403) &&
    rejectsClient(genericMessage ? additional : message)
  ) {
    return agentSessionFailureFact('codexClientUnsupported')
  }
  if (
    info?.error !== 'unauthorized' &&
    !(info?.status === 401 && HTTP_ERROR_KINDS.includes(info.error))
  ) {
    return null
  }
  const text = [message, additional && additional !== message ? additional : null]
    .filter((part): part is string => part !== null)
    .join('\n')
  return agentSessionFailureFact('notSignedIn', {
    account,
    detail: providerDiagnostic(text, 'person')
  })
}
