import type { RuntimeTerminalAgentStatus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { OrcaRuntimeService } from '../../orca-runtime'
import {
  classifyTerminalProcessInspectionFailure,
  isClientOnlyUnverifiableInspection
} from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { isShellProcess } from '../../../../shared/agent-status/process/shell-process-detection'

export type TerminalAgentAbsence = 'no-agent' | 'status-unavailable' | 'gone'

export function agentObservationDeadline(): number {
  return Date.now() + 1_050
}

/** An unresponsive provider may not extend the caller's observation window. */
export async function readAgentStatusBefore<T>(read: Promise<T>, deadline: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const remaining = deadline - Date.now()
    // At the deadline an already available status can win; a pending request gets no extra timer turn.
    if (remaining <= 0) {
      return await Promise.race([
        read,
        Promise.resolve().then(() => {
          throw new Error('terminal_guard_status_unavailable')
        })
      ])
    }
    return await Promise.race([
      read,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('terminal_guard_status_unavailable')), remaining)
      })
    ])
  } catch (error) {
    const failure = classifyTerminalProcessInspectionFailure(error)
    if (failure === 'terminal_gone') {
      throw new Error('terminal_gone')
    }
    if (failure) {
      throw new Error('terminal_guard_status_unavailable')
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

export async function inspectTerminalAgentAbsence(
  runtime: Pick<OrcaRuntimeService, 'inspectTerminalProcess'>,
  handle: string,
  deadline: number
): Promise<TerminalAgentAbsence> {
  if (Date.now() >= deadline) {
    return 'status-unavailable'
  }
  try {
    const inspection = await readAgentStatusBefore(
      runtime.inspectTerminalProcess(handle, { foregroundOnly: true }),
      deadline
    )
    if (isClientOnlyUnverifiableInspection(inspection)) {
      return inspection.reason === 'terminal_gone' ? 'gone' : 'status-unavailable'
    }
    if ('unavailable' in inspection && inspection.unavailable === true) {
      return 'status-unavailable'
    }
    const foreground = inspection.foregroundObservation
    if (foreground) {
      return foreground.verdict === 'observed' && foreground.foregroundKind === 'shell'
        ? 'no-agent'
        : 'status-unavailable'
    }
    // Old hosts can return null for both a live agent and an empty shell.
    return inspection.idleShellProven ||
      (inspection.foregroundProcess && isShellProcess(inspection.foregroundProcess))
      ? 'no-agent'
      : 'status-unavailable'
  } catch (error) {
    if (error instanceof Error && error.message === 'terminal_guard_status_unavailable') {
      return 'status-unavailable'
    }
    const failure = classifyTerminalProcessInspectionFailure(error)
    if (!failure) {
      throw error
    }
    return failure === 'terminal_gone' ? 'gone' : 'status-unavailable'
  }
}

export async function getTerminalAgentStatusWithEvidence(
  runtime: Pick<OrcaRuntimeService, 'getTerminalAgentStatus' | 'inspectTerminalProcess'>,
  handle: string
): Promise<RuntimeTerminalAgentStatus> {
  const deadline = agentObservationDeadline()
  try {
    const status = await readAgentStatusBefore(runtime.getTerminalAgentStatus(handle), deadline)
    if (status.isRunningAgent) {
      return status
    }
    const absence = await inspectTerminalAgentAbsence(runtime, handle, deadline)
    if (absence === 'gone') {
      throw new Error('terminal_gone')
    }
    return { ...status, presenceEvidence: absence === 'no-agent' ? 'shell' : 'unverified' }
  } catch (error) {
    if (error instanceof Error && error.message === 'terminal_guard_status_unavailable') {
      return { handle, isRunningAgent: false, status: null, presenceEvidence: 'unverified' }
    }
    throw error
  }
}
