import type { AuthMethod } from '../generated/acp-protocol.generated'
import { findInErrorChain } from '../../provider-process/provider-error-chain'
import { withProviderRequestTimeout } from '../../provider-process/provider-request-timeout'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'

// Structured metadata is not user-facing diagnostic text.
export function acpErrorDataWords(data: unknown): string | undefined {
  const words =
    typeof data === 'string'
      ? data
      : typeof data === 'object' && data !== null && 'details' in data
        ? data.details
        : undefined
  return typeof words === 'string' && words.trim() ? words : undefined
}

export class AcpRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'AcpRpcError'
  }
}

/** A rejection received from the agent, distinct from local transport failures. */
export class AcpAgentError extends AcpRpcError {
  constructor(code: number, message: string, data?: unknown) {
    super(code, message, data)
    this.name = 'AcpAgentError'
  }
}

/** Explicit structured busy refusal (`data.reason === 'session_busy'`) from an ACP agent. */
export function isAcpSessionBusyError(error: unknown): boolean {
  return (
    error instanceof AcpAgentError &&
    !(error instanceof AcpAuthRequiredError) &&
    error.code !== -32700 &&
    error.code !== -32600 &&
    error.code !== -32601 &&
    error.code !== -32602 &&
    typeof error.data === 'object' &&
    error.data !== null &&
    'reason' in error.data &&
    error.data.reason === 'session_busy'
  )
}

/** The agent rejected a session open because an MCP server's command is not an absolute path. ACP
 *  has no code for it, so all three words must be in an invalid-params answer. */
export function isAcpMcpCommandPathRefusal(error: unknown): boolean {
  if (!(error instanceof AcpAgentError) || error.code !== -32602) {
    return false
  }
  const words = `${error.message}\n${acpErrorDataWords(error.data) ?? ''}`
  return [/\bmcp\b/iu, /\bcommand\b/iu, /\babsolute\b/iu].every((word) => word.test(words))
}

/** Only an agent-declared temporary answer permits retrying a saved conversation. */
export function temporaryAcpProviderAnswer(error: unknown): boolean {
  if (isAcpSessionBusyError(error)) {
    return true
  }
  if (!(error instanceof AcpAgentError) || error.code !== -32603) {
    return false
  }
  if (
    typeof error.data === 'object' &&
    error.data !== null &&
    'errorName' in error.data &&
    (error.data.errorName === 'ServerUnavailable' ||
      error.data.errorName === 'CatalogNotReady' ||
      error.data.errorName === 'ServiceUnavailableError')
  ) {
    return true
  }
  // A mid-turn busy refusal clears once the active turn finishes, so it is temporary.
  return error.message === 'session_busy' || /\bwhen the session is idle\b/iu.test(error.message)
}

export class AcpAuthRequiredError extends AcpAgentError {
  constructor(
    message: string,
    data?: unknown,
    readonly authMethods: AuthMethod[] = []
  ) {
    super(-32000, message, data)
    this.name = 'AcpAuthRequiredError'
  }
}

/** Orca's sign-in prompt message, distinct from an agent-authored error. */
export class AcpSignInPromptError extends AcpAuthRequiredError {}

/** Preserve prompt errors so Orca's diagnostic text is never attributed to the agent. */
export function acpAuthRequiredError(
  error: AcpAgentError,
  authMethods?: AuthMethod[]
): AcpAuthRequiredError {
  return error instanceof AcpSignInPromptError
    ? error
    : new AcpAuthRequiredError(error.message, error.data, authMethods)
}

const acpAuthenticateFailures = new WeakSet<Error>()

/** Marks a failure from ACP `authenticate` so session reopen never replaces a saved conversation. */
export function markAcpAuthenticateFailure<T>(error: T): T {
  if (error instanceof Error) {
    acpAuthenticateFailures.add(error)
  }
  return error
}

export function isAcpAuthenticateFailure(error: unknown): boolean {
  return (
    findInErrorChain(error, (inner) => (acpAuthenticateFailures.has(inner) ? true : undefined)) ===
    true
  )
}

/** Retains the raw answer in `data` and validation failures in `issues`. */
export class AcpInvalidResponseError extends AcpRpcError {
  constructor(
    message: string,
    raw: unknown,
    readonly issues?: unknown
  ) {
    super(-32603, message, raw)
    this.name = 'AcpInvalidResponseError'
  }
}

export class AcpFrameTooLargeError extends Error {
  constructor(
    readonly method: string | null,
    readonly observedBytes: number,
    readonly maxBytes: number
  ) {
    super(
      `ACP${method ? ` ${method}` : ''} message exceeds ${maxBytes} byte limit (${observedBytes} bytes received)`
    )
    this.name = 'AcpFrameTooLargeError'
  }
}

export class AcpConnectionClosedError extends Error {
  constructor(message = 'ACP connection closed') {
    super(message)
    this.name = 'AcpConnectionClosedError'
  }
}

/** The agent stopped reading, usually because it is exiting; Orca refused nothing. */
export class AcpAgentInputClosedError extends AcpConnectionClosedError {}

/** Side-channel compaction helper did not prove exit; retires the session so no turn races it. */
export class AcpCompactionExitUnprovenError extends AcpAgentError {
  readonly retryClose?: () => Promise<boolean>

  constructor(message: string, options?: ErrorOptions & { retryClose?: () => Promise<boolean> }) {
    super(-32603, message)
    if (options?.cause !== undefined) {
      this.cause = options.cause
    }
    this.name = 'AcpCompactionExitUnprovenError'
    this.retryClose = options?.retryClose
  }
}

/** The agent's process ended on its own and its output drained with the call still unanswered.
 *  Its stderr is the agent's own account, shown behind Details. */
export class AcpAgentExitedError extends AcpConnectionClosedError {
  constructor(message: string, stderr = '') {
    super(message)
    this.name = 'AcpAgentExitedError'
    if (stderr) {
      withProviderDiagnostic(this, providerDiagnostic(stderr, 'person'))
    }
  }
}

export class AcpRequestTimeoutError extends Error {
  constructor(
    readonly method: string,
    timeoutMs: number
  ) {
    super(`ACP request timed out: ${method}`)
    this.name = 'AcpRequestTimeoutError'
    withProviderRequestTimeout(this, { method, timeoutMs })
  }
}

/** Null waits for the answer; otherwise `expire` runs once the call goes unanswered. */
export function startAcpRequestDeadline(
  method: string,
  timeoutMs: number | null,
  expire: (error: AcpRequestTimeoutError) => void
): ReturnType<typeof setTimeout> | undefined {
  return timeoutMs === null
    ? undefined
    : setTimeout(() => expire(new AcpRequestTimeoutError(method, timeoutMs)), timeoutMs)
}
