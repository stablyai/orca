import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

export const REUSED_TERMINAL_PROCESS_CHANGED_ERROR =
  'Reused worker terminal process changed before it became ready.'

type ReusedTerminalIdentityRuntime = Pick<OrcaRuntimeService, 'getTerminalProcessIncarnation'>

type ReusedTerminalWorkingRuntime = ReusedTerminalIdentityRuntime &
  Pick<OrcaRuntimeService, 'getTerminalLivenessVerdict' | 'getTerminalAgentStatus'>

/** Whether a different process now backs a reused terminal than at placement. False when none was
 *  pinned or none can be read now: an unreadable identity is unverifiable, not proof of a respawn. */
export function reusedTerminalReplaced(
  runtime: ReusedTerminalIdentityRuntime,
  handle: string,
  expected: string | null | undefined
): boolean {
  if (!expected) {
    return false
  }
  const current = runtime.getTerminalProcessIncarnation(handle)
  return current !== null && current !== expected
}

/** Refuses delivery if a reused terminal's process was replaced since placement. */
export function assertSameReusedTerminalProcess(
  runtime: ReusedTerminalIdentityRuntime,
  handle: string,
  expected: string | null | undefined
): void {
  if (reusedTerminalReplaced(runtime, handle, expected)) {
    throw new Error(REUSED_TERMINAL_PROCESS_CHANGED_ERROR)
  }
}

/** At a readiness deadline: 'replaced' once a different process backs the handle, 'working' while
 *  the exact reused process is live and running an agent turn, else null (unverifiable included). */
export async function reusedDeadlineVerdict(
  runtime: ReusedTerminalWorkingRuntime,
  handle: string,
  expected: string | null | undefined
): Promise<'replaced' | 'working' | null> {
  if (!expected) {
    return null
  }
  const status = await runtime.getTerminalAgentStatus(handle).catch(() => null)
  if (reusedTerminalReplaced(runtime, handle, expected)) {
    return 'replaced'
  }
  if (runtime.getTerminalProcessIncarnation(handle) === null) {
    return null
  }
  const liveness = runtime.getTerminalLivenessVerdict(handle)
  const live = !liveness || liveness.status === 'live'
  return live && status?.isRunningAgent && status.status === 'working' ? 'working' : null
}
