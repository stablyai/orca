// A missing subcommand is a durable capability result; other exits remain failures of this run.
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import { codexErrorText } from './codex-error-address'
import { stderrIndicatesMissingAppServer } from './codex-app-server-capability-signal'
import { CodexAppServerUnsupportedError } from './codex-app-server-session'
import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import {
  providerExitStatusText,
  withLostProviderOutcome
} from '../../provider-process/provider-process-exit-status'
import { providerStderrDetail } from '../../provider-process/provider-stderr-tail'
import type { CodexAppServerExit } from './codex-app-server-connection-types'
import { isWindowsNoMemoryExitCode } from '#shared/shell/launch/windows-path-budget'

const CODEX_STDIN_READ_FAILURE = 'Failed reading stdin:'

export function codexAppServerExitFacts(
  managed: Pick<ManagedProviderProcess, 'child' | 'exitStatus'> &
    Partial<Pick<ManagedProviderProcess, 'stderrTail'>>,
  expected: boolean,
  endedBy: CodexAppServerExit['endedBy']
): CodexAppServerExit {
  const relayStop = managed.exitStatus?.relayStop
  const inputAtExit = managed.exitStatus?.inputAtExit
  const inputFailed = managed.stderrTail?.().includes(CODEX_STDIN_READ_FAILURE) === true
  return {
    expected,
    ...(endedBy ? { endedBy } : {}),
    code: managed.child.exitCode,
    signal: managed.child.signalCode,
    ...(managed.exitStatus?.ownerLost ? { ownerLost: true as const } : {}),
    ...(inputAtExit ? { inputAtExit } : {}),
    ...(inputFailed ? { inputFailed: true as const } : {}),
    ...(relayStop ? { relayStop } : {})
  }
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
  managed: ManagedProviderProcess,
  cause?: Error,
  protocolFailure = false
): Error {
  const error = describeCodexAppServerExit(
    managed.stderrTail(),
    cause,
    protocolFailure,
    // Only the status nothing else explains: an exit Codex reported keeps its own words.
    managed.exitStatus?.ownerLost ||
      (process.platform === 'win32' && isWindowsNoMemoryExitCode(managed.exitStatus?.code))
      ? providerExitStatusText(managed.exitStatus)
      : ''
  )
  return withLostProviderOutcome(
    withProviderSpawnAbsence(error, managed.spawnAbsence),
    managed.child
  )
}

function describeCodexAppServerExit(
  stderrTail: string,
  cause: Error | undefined,
  protocolFailure: boolean,
  how: string
): Error {
  const tail = codexErrorText(providerStderrDetail(stderrTail))
  // The tail is Codex's own stderr: a log, kept behind Details.
  const diagnostic = providerDiagnostic([how, tail].filter(Boolean).join('\n'), 'log')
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
    `codex app-server connection ended${how ? ` ${how}` : ''}${detail}`,
    protocolFailure,
    cause ? { cause } : undefined
  )
  return cause ? error : withProviderDiagnostic(error, diagnostic)
}
