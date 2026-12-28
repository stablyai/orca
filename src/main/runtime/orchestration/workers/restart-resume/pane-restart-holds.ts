import {
  resolveUnreportedExitCause,
  UNVERIFIED_PROCESS_EXIT_CODE
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import type { AutomaticSwitchTerminalPane } from '../../../../providers/accounts/automatic-switch-adapter'
import {
  capturePaneRestartWorker,
  paneDispatch,
  type PaneRestartWorker
} from '../../../terminal/lifecycle/pane-restart-worker'
import { terminalLastOutput } from '../../../terminal/output/tail/terminal-tail-read'
import type { RuntimePtyWorktreeRecord } from '../../../terminal/records/runtime-terminal-state-records'
import type { WorkerRecoveryDeps } from '../worker-recovery-contract'
import type { PaneRestartOwner } from './restart-resume-holds'
import type { TerminalWorkerRestartResume } from './terminal-worker-restart-resume'

/** Keeps a worker's Dispatch open while its pane is deliberately restarted. */
export class PaneRestartHolds {
  constructor(
    private readonly deps: Pick<WorkerRecoveryDeps, 'orchestration' | 'records' | 'workers'>,
    private readonly resume: TerminalWorkerRestartResume
  ) {}

  /** The Dispatch a pane's restart would interrupt: null when it runs none, or that can't be read. */
  dispatchIdOf(paneKey: string): string | null | undefined {
    const { orchestration } = this.deps
    if (!orchestration.openedDb) {
      return undefined
    }
    try {
      return orchestration.openedDb.dispatchLookup.getActiveDispatchForPane(paneKey)?.id ?? null
    } catch {
      // A dispatch visible at restart still vetoes the move.
      return null
    }
  }

  capture(pane: AutomaticSwitchTerminalPane): PaneRestartWorker {
    const { orchestration, records, workers } = this.deps
    const { pty, paneKey } = pane
    return capturePaneRestartWorker(
      {
        db: () => orchestration.openedDb,
        handle: (ptyId) => records.handleByPtyId.get(ptyId),
        process: (ptyId) => {
          const incarnation = records.ptysById.get(ptyId)?.incarnationId
          return incarnation ? `${ptyId}:${incarnation}` : null
        },
        replayAgentExit: () => workers.observeWorkerAgentExit(paneKey),
        resume: this.resume,
        hold: (owner) =>
          pty.incarnationId ? this.hold(pty, pty.incarnationId, paneKey, owner) : null
      },
      pane
    )
  }

  hold(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: string,
    paneKey: string,
    owner?: PaneRestartOwner
  ): (() => void) | null | undefined {
    const { orchestration, records, workers } = this.deps
    const { ptyId } = pty
    const known = records.handleByPtyId.get(ptyId)
    // Read before any handle is issued: most restarted panes run no worker.
    const dispatch = paneDispatch(orchestration.openedDb, known, paneKey)
    // A restored pane's handle is issued on first use, as the killed agent's end hook would.
    const handle = dispatch ? (known ?? records.getTerminalHandleForPaneKey(paneKey)) : null
    if (!dispatch || !handle) {
      return undefined
    }
    return this.resume.holdAcrossPaneRestart(
      dispatch.id,
      paneKey,
      `${ptyId}:${incarnationId}`,
      // Fails the worker only if this terminal never reports its exit.
      () =>
        workers.failActiveDispatchOnExit(
          handle,
          paneKey,
          resolveUnreportedExitCause(UNVERIFIED_PROCESS_EXIT_CODE),
          terminalLastOutput(
            records.ptysById.get(ptyId)?.incarnationId === incarnationId ? pty : undefined
          )
        ),
      owner
    )
  }
}
