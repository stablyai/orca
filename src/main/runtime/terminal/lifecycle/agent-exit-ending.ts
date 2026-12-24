import {
  describeTerminalExitCause,
  OPERATOR_CLOSE_EXIT_CAUSE
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

// A terminal stop records no requester: a person's close and an agent's `terminal close` read alike.
export const CLOSED_WORKER_GONE = {
  reason: 'lost',
  closedBy: 'unrecorded',
  cause: 'it was closed in Orca'
} as const

/** How a worker's proven agent end settles its Dispatch; `closed`: someone is closing its terminal. */
export function agentExitEnding(closed: boolean) {
  return closed
    ? {
        error: describeTerminalExitCause(OPERATOR_CLOSE_EXIT_CAUSE),
        options: { terminationReason: OPERATOR_CLOSE_EXIT_CAUSE.kind },
        gone: CLOSED_WORKER_GONE
      }
    : {
        error: "The worker's agent exited",
        gone: {
          reason: 'exited' as const,
          cause: 'its agent exited; its terminal is still open'
        }
      }
}
