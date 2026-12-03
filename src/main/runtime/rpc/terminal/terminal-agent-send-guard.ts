import type { OrcaRuntimeService } from '../../orca-runtime'

import {
  readAgentStatusBefore,
  inspectTerminalAgentAbsence,
  agentObservationDeadline,
  type TerminalAgentAbsence
} from './terminal-agent-absence'

const AGENT_STATUS_RECHECK_INTERVAL_MS = 150
// Leave time for host replies, then one final in-memory status read before expiry.
const FINAL_STATUS_READ_LEADS_MS = [
  AGENT_STATUS_RECHECK_INTERVAL_MS / 2,
  AGENT_STATUS_RECHECK_INTERVAL_MS / 4,
  1
] as const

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
  const finalWindowStarts = deadline - AGENT_STATUS_RECHECK_INTERVAL_MS
  let nextFinalRead = 0
  let inspection: Promise<{ absence: TerminalAgentAbsence } | { error: unknown }> | undefined
  let inspectionTimer: ReturnType<typeof setTimeout> | undefined
  const beginInspection = () => {
    inspection ??= inspectTerminalAgentAbsence(options.runtime, options.handle, deadline).then(
      (absence) => ({ absence }),
      (error: unknown) => ({ error })
    )
  }
  try {
    while (performance.now() < deadline) {
      options.assertWritable()
      let agentStatus
      try {
        agentStatus = await readAgentStatusBefore(
          () => options.runtime.getTerminalAgentStatus(options.handle),
          deadline
        )
      } catch (error) {
        if (isTerminalAgentStatusNotWritable(error)) {
          throw new Error('terminal_guard_not_writable')
        }
        if (
          error instanceof Error &&
          error.message === 'terminal_guard_status_unavailable' &&
          performance.now() >= deadline
        ) {
          break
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
            () => options.runtime.isTerminalAgentApprovalUnseen(options.handle),
            deadline
          )
        ) {
          throw new Error('terminal_guard_approval_unseen')
        }
        options.assertWritable()
        return
      }
      const checkedAt = performance.now()
      if (checkedAt >= deadline) {
        break
      }
      let nextReadAt = Math.min(checkedAt + AGENT_STATUS_RECHECK_INTERVAL_MS, finalWindowStarts)
      if (checkedAt >= finalWindowStarts) {
        beginInspection()
        nextReadAt = deadline
        while (nextFinalRead < FINAL_STATUS_READ_LEADS_MS.length) {
          const checkpoint = deadline - FINAL_STATUS_READ_LEADS_MS[nextFinalRead++]!
          if (checkpoint > checkedAt) {
            nextReadAt = checkpoint
            break
          }
        }
      } else if (inspectionTimer === undefined) {
        // A later status call may still be in flight when the final observation window opens.
        inspectionTimer = setTimeout(beginInspection, Math.ceil(finalWindowStarts - checkedAt))
      }
      const waitMs = Math.ceil(nextReadAt - performance.now())
      if (waitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, waitMs))
      }
    }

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
  } finally {
    clearTimeout(inspectionTimer)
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
