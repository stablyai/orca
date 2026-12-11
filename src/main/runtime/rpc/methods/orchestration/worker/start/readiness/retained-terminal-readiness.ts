import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

export const RETAINED_PROCESS_CHANGED_ERROR =
  'Retained worker terminal process changed before it became ready.'

type RetainedTerminalIdentityRuntime = Pick<OrcaRuntimeService, 'getTerminalProcessIncarnation'>

type RetainedTerminalWorkingRuntime = RetainedTerminalIdentityRuntime &
  Pick<OrcaRuntimeService, 'getTerminalLivenessVerdict' | 'getTerminalAgentStatus'>

/** Whether a different process now backs a reused terminal than at placement. False when none was
 *  pinned or none can be read now: an unreadable identity is unverifiable, not proof of a respawn. */
export function retainedTerminalReplaced(
  runtime: RetainedTerminalIdentityRuntime,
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
export function assertSameRetainedTerminalProcess(
  runtime: RetainedTerminalIdentityRuntime,
  handle: string,
  expected: string | null | undefined
): void {
  if (retainedTerminalReplaced(runtime, handle, expected)) {
    throw new Error(RETAINED_PROCESS_CHANGED_ERROR)
  }
}

/** At a readiness deadline: 'replaced' once a different process backs the handle, 'working' while
 *  the exact retained process is live and running an agent turn, else null (unverifiable included). */
export async function retainedDeadlineVerdict(
  runtime: RetainedTerminalWorkingRuntime,
  handle: string,
  expected: string | null | undefined
): Promise<'replaced' | 'working' | null> {
  if (!expected) {
    return null
  }
  const status = await runtime.getTerminalAgentStatus(handle).catch(() => null)
  const current = runtime.getTerminalProcessIncarnation(handle)
  if (current === null) {
    return null
  }
  if (current !== expected) {
    return 'replaced'
  }
  const liveness = runtime.getTerminalLivenessVerdict(handle)
  const live = !liveness || liveness.status === 'live'
  return live && status?.isRunningAgent && status.status === 'working' ? 'working' : null
}
