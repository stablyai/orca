import type { RuntimeTerminalAgentStatus } from '../../../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'

export type RetainedTerminalProcessIdentity = {
  ptyId: string | null
  paneKey: string
  processIncarnation: string
}

export type RetainedTerminalWorkingState = 'working' | 'identity_changed' | 'not_working'

export const RETAINED_PROCESS_CHANGED_ERROR =
  'Retained worker terminal process changed before it became ready.'

type RetainedTerminalIdentityRuntime = Partial<
  Pick<
    OrcaRuntimeService,
    | 'getOrchestrationDispatchAuthority'
    | 'getTerminalPaneKey'
    | 'getTerminalProcessIncarnation'
    | 'getTerminalPtyIdForHandle'
  >
>

type RetainedTerminalWorkingRuntime = RetainedTerminalIdentityRuntime &
  Partial<Pick<OrcaRuntimeService, 'getTerminalLivenessVerdict' | 'getTerminalAgentStatus'>>

/** Snapshots the live pane and PTY process identity backing a reused terminal handle. */
export function readRetainedTerminalProcessIdentity(
  runtime: RetainedTerminalIdentityRuntime,
  handle: string
): RetainedTerminalProcessIdentity | null {
  try {
    const authority = runtime.getOrchestrationDispatchAuthority?.(handle)
    const paneKey = authority?.paneKey ?? runtime.getTerminalPaneKey?.(handle) ?? null
    const processIncarnation =
      authority?.processIncarnation ?? runtime.getTerminalProcessIncarnation?.(handle) ?? null
    if (!paneKey || !processIncarnation) {
      return null
    }
    const ptyId = runtime.getTerminalPtyIdForHandle?.(handle) ?? null
    return { ptyId, paneKey, processIncarnation }
  } catch {
    return null
  }
}

export function sameRetainedTerminalProcess(
  current: RetainedTerminalProcessIdentity | null,
  expected: RetainedTerminalProcessIdentity
): boolean {
  return (
    current !== null &&
    current.paneKey === expected.paneKey &&
    current.processIncarnation === expected.processIncarnation &&
    (expected.ptyId === null || current.ptyId === expected.ptyId)
  )
}

/** Refuses delivery if a reused terminal's pane or PTY incarnation changed since placement. */
export function assertSameRetainedTerminalProcess(
  runtime: RetainedTerminalIdentityRuntime,
  handle: string,
  expected: RetainedTerminalProcessIdentity | null | undefined
): void {
  if (
    expected &&
    !sameRetainedTerminalProcess(readRetainedTerminalProcessIdentity(runtime, handle), expected)
  ) {
    throw new Error(RETAINED_PROCESS_CHANGED_ERROR)
  }
}

/** Verifies that the exact retained terminal process is still live and actively running an agent turn. */
export async function checkRetainedTerminalWorking(
  runtime: RetainedTerminalWorkingRuntime,
  handle: string,
  expected: RetainedTerminalProcessIdentity | null
): Promise<RetainedTerminalWorkingState> {
  if (!expected) {
    return 'not_working'
  }
  if (
    !sameRetainedTerminalProcess(readRetainedTerminalProcessIdentity(runtime, handle), expected)
  ) {
    return 'identity_changed'
  }
  const livenessBefore = runtime.getTerminalLivenessVerdict?.(handle)
  if (livenessBefore && livenessBefore.status !== 'live') {
    return 'not_working'
  }
  if (!runtime.getTerminalAgentStatus) {
    return 'not_working'
  }
  let status: RuntimeTerminalAgentStatus
  try {
    status = await runtime.getTerminalAgentStatus(handle)
  } catch {
    return sameRetainedTerminalProcess(
      readRetainedTerminalProcessIdentity(runtime, handle),
      expected
    )
      ? 'not_working'
      : 'identity_changed'
  }
  if (
    !sameRetainedTerminalProcess(readRetainedTerminalProcessIdentity(runtime, handle), expected)
  ) {
    return 'identity_changed'
  }
  const livenessAfter = runtime.getTerminalLivenessVerdict?.(handle)
  if (livenessAfter && livenessAfter.status !== 'live') {
    return 'not_working'
  }
  return status.isRunningAgent && status.status === 'working' ? 'working' : 'not_working'
}
