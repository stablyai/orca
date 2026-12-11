import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

export const RETAINED_PROCESS_CHANGED_ERROR =
  'Retained worker terminal process changed before it became ready.'

type RetainedTerminalIdentityRuntime = Pick<OrcaRuntimeService, 'getTerminalProcessIncarnation'>

type RetainedTerminalWorkingRuntime = RetainedTerminalIdentityRuntime &
  Pick<OrcaRuntimeService, 'getTerminalLivenessVerdict' | 'getTerminalAgentStatus'>

/** The process behind a reused terminal handle: a pane move keeps it, a respawned PTY replaces it.
 *  Null when the handle no longer resolves to a process. */
export function readRetainedTerminalIncarnation(
  runtime: RetainedTerminalIdentityRuntime,
  handle: string
): string | null {
  try {
    return runtime.getTerminalProcessIncarnation(handle)
  } catch {
    return null
  }
}

/** Whether a reused terminal's process was replaced since placement; false when none was pinned. */
export function retainedTerminalReplaced(
  runtime: RetainedTerminalIdentityRuntime,
  handle: string,
  expected: string | null | undefined
): boolean {
  return Boolean(expected) && readRetainedTerminalIncarnation(runtime, handle) !== expected
}

/** Refuses delivery if a reused terminal's process was replaced since placement. */
export function assertSameRetainedTerminalProcess(
  runtime: RetainedTerminalIdentityRuntime,
  handle: string,
  expected: string | null | undefined
): void {
  if (retainedTerminalReplaced(runtime, handle, expected)) {
    throw new Error(RETAINED_PROCESS_CHANGED_ERROR)
  }
}

/** At a readiness deadline: 'extend' only while the exact retained process is live and running an
 *  agent turn; 'replaced' once a different process backs the handle. */
export async function retainedDeadlineVerdict(
  runtime: RetainedTerminalWorkingRuntime,
  handle: string,
  expected: string | null | undefined,
  extendable: boolean
): Promise<'extend' | 'replaced' | 'expire'> {
  if (!expected) {
    return 'expire'
  }
  const replaced = () => retainedTerminalReplaced(runtime, handle, expected)
  const live = () => {
    const verdict = runtime.getTerminalLivenessVerdict(handle)
    return !verdict || verdict.status === 'live'
  }
  if (replaced()) {
    return 'replaced'
  }
  if (!extendable || !live()) {
    return 'expire'
  }
  const status = await runtime.getTerminalAgentStatus(handle).catch(() => null)
  if (replaced()) {
    return 'replaced'
  }
  return status?.isRunningAgent && status.status === 'working' && live() ? 'extend' : 'expire'
}
