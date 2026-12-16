import { RuntimePtyExitWorkerObservation } from './pty-exit-worker-observation'
import {
  isProvenProcessExit,
  UNVERIFIED_PROCESS_EXIT_CODE,
  resolveUnreportedExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { terminalLastOutput } from '../output/tail/terminal-tail-read'
import { PaneOwnerContentionError } from '../../../ipc/pty/pane/pane-spawn-operation'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type { RestoredPane, StartedPty } from '../recovery/restored-pane-start'
import { stopReplacedTerminals } from '../recovery/layout-command-pane-starts'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** Main's stop of a terminal it replaces in its pane, and the start that replaces it. */
export abstract class RuntimeReplacedPaneStop extends RuntimePtyExitWorkerObservation {
  /** Stops the terminals a layout command replaces before its write; false keeps their bindings. */
  protected stopLayoutCommandTerminals(
    command: WindowLayoutCommand,
    ptyIds: readonly string[]
  ): boolean {
    const restartedPaneKey = command.type === 'restartPane' ? command.paneKey : undefined
    return stopReplacedTerminals(ptyIds, (ptyId) => {
      this.forgetRestoredPaneStart(ptyId)
      const verdict = this.getPtyLivenessVerdict(ptyId)
      const pty = this.ptysById.get(ptyId)
      // Require proven exit before skipping kill; daemon hasPty only covers attached sessions, not surviving unattached ones.
      const alreadyStopped =
        verdict?.status === 'exited' ||
        (pty !== undefined &&
          !pty.connected &&
          pty.lastExitCode !== null &&
          isProvenProcessExit(pty.lastExitCode))
      if (alreadyStopped) {
        return true
      }
      const settleStop = this.markReplacedPaneStop(ptyId, restartedPaneKey)
      const killed = this.ptyController?.kill(ptyId) ?? false
      settleStop(killed)
      return killed
    })
  }

  /** Main's start of a pane its layout command wrote. A restart whose start resumed nothing there
   *  (the pane is gone, or it failed before its terminal started) reports the worker its stop held
   *  at once, not after the in-place wait. */
  protected startLayoutCommandPane(
    command: WindowLayoutCommand,
    pane: RestoredPane
  ): Promise<StartedPty | null> {
    const started = this.ensureRestoredPaneStarted(pane, {
      byLayoutCommand: true,
      ...(command.type === 'restartPane'
        ? { trackAsWindowStart: true as const, resumeOnSelectedAccount: true as const }
        : {})
    })
    if (command.type !== 'restartPane') {
      return started
    }
    const resumedNothing = (): void =>
      this.terminalWorkerRestartResume.releaseReplacedPane(command.paneKey, null)
    return started.then(
      (pty) => {
        if (!pty) {
          resumedNothing()
        }
        return pty
      },
      (error: unknown) => {
        // Contention: another terminal runs in the pane, maybe the worker's own resumed agent.
        if (!(error instanceof PaneOwnerContentionError)) {
          resumedNothing()
        }
        throw error
      }
    )
  }

  /** Call the result once with whether the stop landed. A restart (`restartedPaneKey`) resumes the
   *  pane's agent but does not wait for this terminal's exit, which may come before or after the
   *  replacement binds: the pane's worker is held from the stop on, keyed to this process. */
  private markReplacedPaneStop(
    ptyId: string,
    restartedPaneKey: string | undefined
  ): (stopped: boolean) => void {
    const pty = this.ptysById.get(ptyId)
    const incarnationId = pty?.incarnationId ?? null
    // 'replaced': a late exit must leave the pane for the start that replaces this terminal.
    const settleStop = this.intentionalPtyStops.mark(ptyId, 'replaced', incarnationId)
    // Local only, as a resuming replacement's exit holds its worker.
    const releaseWorker =
      restartedPaneKey && pty?.incarnationId && pty.connectionId == null
        ? this.holdWorkerAcrossRestart(pty, pty.incarnationId, restartedPaneKey)
        : undefined
    return (stopped) => {
      if (!stopped) {
        releaseWorker?.()
      }
      settleStop(stopped)
    }
  }

  private holdWorkerAcrossRestart(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: string,
    paneKey: string
  ): (() => void) | undefined {
    const { ptyId } = pty
    const db = this._orchestrationDb
    const known = this.handleByPtyId.get(ptyId)
    // Read before any handle is issued: most restarted panes run no worker.
    const dispatch = known
      ? db?.getActiveDispatchForTerminal(known, paneKey)
      : db?.getActiveDispatchForPane(paneKey)
    // A restored pane's handle is issued on first use, as the killed agent's end hook would.
    const handle = dispatch ? (known ?? this.getTerminalHandleForPaneKey(paneKey)) : null
    if (!dispatch || !handle) {
      return undefined
    }
    return this.terminalWorkerRestartResume.holdAcrossPaneRestart(
      dispatch.id,
      paneKey,
      `${ptyId}:${incarnationId}`,
      // Fails the worker only if this terminal never reports its exit.
      () =>
        this.failActiveDispatchOnExit(
          handle,
          paneKey,
          resolveUnreportedExitCause(UNVERIFIED_PROCESS_EXIT_CODE),
          terminalLastOutput(
            this.ptysById.get(ptyId)?.incarnationId === incarnationId ? pty : undefined
          )
        )
    )
  }
}
