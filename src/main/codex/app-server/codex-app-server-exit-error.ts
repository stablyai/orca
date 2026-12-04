// A missing subcommand is a durable capability result; other exits remain failures of this run.
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { stderrIndicatesMissingAppServer } from './codex-app-server-capability-signal'
import { CodexAppServerUnsupportedError } from './codex-app-server-request-error'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { withLostProviderOutcome } from '../../provider-process/provider-process-exit-status'

const EXIT_DETAIL_MAX_CHARS = 400

export function codexAppServerStderrDetail(stderr: string): string {
  return stderr.trim().slice(0, EXIT_DETAIL_MAX_CHARS)
}

export function buildEarlyCodexAppServerExitError(managed: ManagedProviderProcess): Error {
  const stderr = managed.stderrTail()
  const detail = codexAppServerStderrDetail(stderr)
  if (stderrIndicatesMissingAppServer(stderr)) {
    return new CodexAppServerUnsupportedError(
      `codex CLI does not support the app-server subcommand: ${detail}`
    )
  }
  return withLostProviderOutcome(
    new Error(
      `codex app-server exited before completing the session${stderr ? `: ${detail}` : ''}`
    ),
    managed.child
  )
}

/** The transport ended. Protocol failures are Orca refusing what Codex wrote, so not an exit. */
export class CodexAppServerExitError extends Error {
  constructor(
    message: string,
    readonly protocolFailure = false,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'CodexAppServerExitError'
  }
}

export function buildCodexAppServerExitError(
  stderrTail: string,
  cause?: Error,
  protocolFailure = false
): Error {
  const tail = codexAppServerStderrDetail(stderrTail)
  // The tail is Codex's own stderr: a log, kept behind Details.
  const diagnostic = providerDiagnostic(tail, 'log')
  if (stderrIndicatesMissingAppServer(stderrTail)) {
    return withProviderDiagnostic(
      new CodexAppServerUnsupportedError(
        `codex CLI does not support the app-server subcommand: ${tail}`
      ),
      diagnostic
    )
  }
  const detail = cause ? `: ${cause.message}` : tail ? `: ${tail}` : ''
  const error = new CodexAppServerExitError(
    `codex app-server connection ended${detail}`,
    protocolFailure,
    cause ? { cause } : undefined
  )
  return cause ? error : withProviderDiagnostic(error, diagnostic)
}
