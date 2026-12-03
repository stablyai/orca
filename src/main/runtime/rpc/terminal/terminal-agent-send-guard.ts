import type { OrcaRuntimeService } from '../../orca-runtime'

import {
  readAgentStatusBefore,
  inspectTerminalAgentAbsence,
  agentObservationDeadline,
  type TerminalAgentAbsence
} from './terminal-agent-absence'

const AGENT_STATUS_RECHECK_INTERVAL_MS = 150

type AssertTerminalAgentSendableOptions = {
  runtime: Pick<
    OrcaRuntimeService,
    'getTerminalAgentStatus' | 'inspectTerminalProcess' | 'isTerminalAgentApprovalUnseen'
  >
  handle: string
  assertWritable: () => void
}

export async function assertTerminalAgentSendable(
  options: AssertTerminalAgentSendableOptions
): Promise<void> {
  const deadline = agentObservationDeadline()
  let absence: TerminalAgentAbsence | undefined
  while (true) {
    options.assertWritable()
    let agentStatus
    try {
      agentStatus = await readAgentStatusBefore(
        options.runtime.getTerminalAgentStatus(options.handle),
        deadline
      )
    } catch (error) {
      if (isTerminalAgentStatusNotWritable(error)) {
        throw new Error('terminal_guard_not_writable')
      }
      throw error
    }
    options.assertWritable()
    if (agentStatus.isRunningAgent) {
      if (agentStatus.status === 'permission') {
        throw new Error('terminal_guard_permission')
      }
      if (
        await readAgentStatusBefore(
          options.runtime.isTerminalAgentApprovalUnseen(options.handle),
          deadline
        )
      ) {
        throw new Error('terminal_guard_approval_unseen')
      }
      options.assertWritable()
      return
    }
    if (!absence && deadline - Date.now() <= AGENT_STATUS_RECHECK_INTERVAL_MS) {
      absence = await inspectTerminalAgentAbsence(options.runtime, options.handle, deadline)
      options.assertWritable()
      if (absence === 'gone') {
        throw new Error('terminal_guard_not_writable')
      }
    }
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      throw new Error(
        absence === 'no-agent' ? 'terminal_guard_no_agent' : 'terminal_guard_status_unavailable'
      )
    }
    // Title/foreground caches update asynchronously; require fresh positive evidence within one wall-clock bound, including slow SSH reads.
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(AGENT_STATUS_RECHECK_INTERVAL_MS, remainingMs))
    )
  }
}

function isTerminalAgentStatusNotWritable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return [
    'terminal_not_writable',
    'terminal_handle_stale',
    'terminal_gone',
    'terminal_exited'
  ].some((code) => message.includes(code))
}
