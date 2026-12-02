import {
  type TerminalExitCause,
  describeTerminalExitCause,
  isDeliberateTerminalExit
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { noticeKeptOpenWorkerTerminalLost } from '../../orchestration/workers/reports/kept-open-worker-terminal-loss'

type EndedTerminalSurface = { handle: string; paneKey: string | null }

/** A terminal's real end: not a sleep, restart in place or lost host. */
export type LostTerminalEnd = {
  exitPaneKeys: Iterable<string>
  exitedSurfaces: readonly EndedTerminalSurface[]
  ptyId: string
  exitIncarnationId: PtyIncarnationId | undefined
  /** Null when the process's death is not certified: it may still run, so nothing was lost. */
  lostCause: TerminalExitCause | null
}

type KeptOpenExitRuntime = {
  getTerminalProcessIncarnation(handle: string): string | null
  notifyMessageArrived(handle: string, messageType?: string): void
}

/** A settled worker's kept-open terminal or agent ended with nobody releasing it: its coordinator hears how to reopen it. */
export function noticeKeptOpenWorkerTerminalExits(
  db: OrchestrationDb | null | undefined,
  runtime: KeptOpenExitRuntime,
  surfaces: readonly EndedTerminalSurface[],
  cause: TerminalExitCause | 'agent_exited'
): void {
  if (!db) {
    return
  }
  const described =
    cause === 'agent_exited'
      ? 'its agent exited and left only a shell in its terminal'
      : isDeliberateTerminalExit(cause)
        ? 'its terminal was closed in Orca'
        : `its terminal ended (${describeTerminalExitCause(cause)})`
  for (const { handle, paneKey } of surfaces) {
    try {
      const processIncarnation = runtime.getTerminalProcessIncarnation(handle)
      const resource = processIncarnation
        ? db.getWorkerTerminalResourceByProcessIncarnation(processIncarnation)
        : db.getWorkerTerminalResourceByHandle(handle)
      if (resource && !(paneKey && resource.pane_key && resource.pane_key !== paneKey)) {
        noticeKeptOpenWorkerTerminalLost(db, resource, described, (mailbox, type) =>
          runtime.notifyMessageArrived(mailbox, type)
        )
      }
    } catch (error) {
      console.warn('[orchestration] could not tell a kept-open worker terminal ended', error)
    }
  }
}
