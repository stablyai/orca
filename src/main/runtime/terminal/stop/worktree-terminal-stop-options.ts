import type { PtyList } from '../records/runtime-terminal-state-records'

export type WorktreeTerminalStopOptions = {
  /** Whose terminals: a list's own (`ptyInList`), or `every` when the workspace itself goes away. */
  list: PtyList | 'every'
  deadline?: number
  /** Past the deadline, still send each remaining PTY a stop without waiting on it. Only for a
   *  caller giving the PTYs up for good: the stop is recorded and may land after it returns. */
  requestStopsPastDeadline?: boolean
  stopPty?: (
    ptyId: string,
    stop: () => Promise<boolean>
  ) => Promise<{ stopped: boolean; owner: boolean }>
  /** Authoritative id for an orphan whose selector no longer resolves. */
  resolvedWorktreeId?: string
  resolvedConnectionId?: string | null
  resolvedRuntimeEnvironmentId?: string
  /** Stop the terminals of tabs the user pinned too. Only for teardown that takes the workspace
   *  away for good; a pin must survive every ordinary in-process stop. */
  includePinned?: boolean
}
