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
  let inspection: Promise<{ absence: TerminalAgentAbsence } | { error: unknown }> | undefined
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
    const remainingMs = deadline - Date.now()
    let recheckInMs = Math.min(AGENT_STATUS_RECHECK_INTERVAL_MS, remainingMs)
    if (!inspection && remainingMs <= AGENT_STATUS_RECHECK_INTERVAL_MS) {
      // Start the last status retry with time for its reply, while foreground inspection is still in flight.
      recheckInMs = Math.ceil(remainingMs / 2)
      inspection = inspectTerminalAgentAbsence(options.runtime, options.handle, deadline).then(
        (absence) => ({ absence }),
        (error: unknown) => ({ error })
      )
    }
    if (remainingMs <= 0) {
      const result = await inspection
      options.assertWritable()
      if (result && 'error' in result) {
        throw result.error
      }
      if (result?.absence === 'gone') {
        throw new Error('terminal_guard_not_writable')
      }
      throw new Error(
        result?.absence === 'no-agent'
          ? 'terminal_guard_no_agent'
          : 'terminal_guard_status_unavailable'
      )
    }
    // Title/foreground caches update asynchronously; require fresh positive evidence within one wall-clock bound, including slow SSH reads.
    await new Promise((resolve) => setTimeout(resolve, recheckInMs))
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
