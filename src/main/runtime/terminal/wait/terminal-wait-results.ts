import type {
  RuntimeTerminalState,
  RuntimeTerminalWait,
  RuntimeTerminalWaitBlockedReason,
  RuntimeTerminalWaitCondition,
  RuntimeTerminalWaitObservedState
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import {
  isDeliberateTerminalExit,
  type TerminalExitCause
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'

type ReadonlyTerminalStateRecord = {
  connected: boolean
  lastExitCode: number | null
  lastExitCause?: TerminalExitCause | null
  lastExitUnasked?: boolean
}

/** The exit cause a readiness wait reports: a stop Orca made unasked names none. */
function readinessExitCause(
  pty: ReadonlyTerminalStateRecord
): TerminalExitCause | null | undefined {
  const cause = pty.lastExitCause
  return cause && pty.lastExitUnasked && isDeliberateTerminalExit(cause) ? null : cause
}

export function buildPtyTerminalWaitExitError(pty: ReadonlyTerminalStateRecord): Error {
  return Object.assign(new Error('terminal_exited'), { terminalExitCause: readinessExitCause(pty) })
}

/** Whether the terminal a failed start waited on was closed by someone, which is no fault of its agent. */
export function isOperatorClosedTerminalError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'terminalExitCause' in error &&
    typeof error.terminalExitCause === 'object' &&
    error.terminalExitCause !== null &&
    'kind' in error.terminalExitCause &&
    error.terminalExitCause.kind === 'operator_close'
  )
}

/** The process exit a terminal wait error proves; operator closes and unreported causes prove nothing. */
export function readProvenTerminalExit(error: unknown): TerminalExitCause | null {
  const cause =
    error instanceof Error && error.message === 'terminal_exited' && 'terminalExitCause' in error
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: buildPtyTerminalWaitExitError attaches the PTY's recorded cause.
        (error.terminalExitCause as TerminalExitCause | null | undefined)
      : null
  return cause?.kind === 'exited' || cause?.kind === 'signaled' ? cause : null
}

export function getTerminalState(leaf: ReadonlyTerminalStateRecord): RuntimeTerminalState {
  if (leaf.connected) {
    return 'running'
  }
  if (leaf.lastExitCode !== null) {
    return 'exited'
  }
  return 'unknown'
}

export function buildPtyTerminalWaitResult(
  handle: string,
  condition: RuntimeTerminalWaitCondition,
  pty: ReadonlyTerminalStateRecord
): RuntimeTerminalWait {
  return buildTerminalWait(
    handle,
    condition,
    getPtyTerminalState(pty),
    pty.lastExitCode,
    undefined,
    condition === 'exit' ? pty.lastExitCause : readinessExitCause(pty)
  )
}

export function buildPtyTerminalWaitBlockedResult(
  handle: string,
  condition: RuntimeTerminalWaitCondition,
  pty: ReadonlyTerminalStateRecord,
  blockedReason: RuntimeTerminalWaitBlockedReason
): RuntimeTerminalWait {
  return buildTerminalWait(
    handle,
    condition,
    getPtyTerminalState(pty),
    pty.lastExitCode,
    blockedReason,
    condition === 'exit' ? pty.lastExitCause : readinessExitCause(pty)
  )
}

export function buildTerminalWait(
  handle: string,
  condition: RuntimeTerminalWaitCondition,
  status: RuntimeTerminalState,
  exitCode: number | null,
  blockedReason?: RuntimeTerminalWaitBlockedReason,
  exitCause?: TerminalExitCause | null
): RuntimeTerminalWait {
  const observedState: RuntimeTerminalWaitObservedState =
    blockedReason ?? (condition === 'tui-idle' && status === 'running' ? 'tui-idle' : status)
  return {
    handle,
    condition,
    satisfied: blockedReason === undefined,
    observedState,
    status,
    // Only a process that ended by itself has a code: hosts report 0 for a signal, and macOS login always does.
    exitCode: exitCause && exitCause.kind !== 'exited' ? null : exitCode,
    ...(exitCause ? { exitCause } : {}),
    ...(blockedReason ? { blockedReason } : {})
  }
}

export function getPtyTerminalState(pty: ReadonlyTerminalStateRecord): RuntimeTerminalState {
  return pty.connected ? 'running' : pty.lastExitCode !== null ? 'exited' : 'unknown'
}
