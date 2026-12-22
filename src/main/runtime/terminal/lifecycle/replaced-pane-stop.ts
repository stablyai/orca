import { withTimeout } from '../../../../shared/concurrency/promise-timeout-fallback'
import { SPLIT_PANE_START_TIMEOUT_MS } from '../launch/terminal-split-wait-timeout'
import { isHostShuttingDown } from '../../../startup/quit/host-shutdown-state'
import { capturePaneRestartWorker, paneDispatch } from './pane-restart-worker'
import type { AutomaticSwitchTerminalPane } from '../../../providers/accounts/automatic-switch-adapter'
import type { PaneRestartOwner } from '../../orchestration/workers/restart-resume/restart-resume-holds'
import { RuntimePtyExitWorkerObservation } from './pty-exit-worker-observation'
import {
  isProvenProcessExit,
  UNVERIFIED_PROCESS_EXIT_CODE,
  resolveUnreportedExitCause
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { terminalLastOutput } from '../output/tail/terminal-tail-read'
import { PaneOwnerContentionError } from '../../../ipc/pty/pane/pane-spawn-operation'
import {
  armRuntimeCodexAccountRestart,
  canMoveReplacementCodexAccount
} from '../../../ipc/pty/host-env/codex-restart-runtime'
import { OBSERVED_EXIT_RECORD_WAIT_MS } from '../../../ipc/pty/runtime/kill'
import type { WindowLayoutCommand } from '../layout/runtime-layout-apply'
import type {
  RestoredPane,
  RestoredPaneStartPlan,
  RestoredPaneTrigger,
  StartedPty
} from '../recovery/restored-pane-start'
import { stopReplacedTerminals } from '../recovery/layout-command-pane-starts'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'

/** Main's stop of a terminal it replaces in its pane, and the start that replaces it. */
export abstract class RuntimeReplacedPaneStop extends RuntimePtyExitWorkerObservation {
  /** The local Codex terminal each Restart stopped; held per command, so a refused write leaves nothing. */
  private readonly replacedCodexPtyIds = new WeakMap<WindowLayoutCommand, string>()

  abstract waitForPtyExitRecord(ptyId: string, timeoutMs: number): Promise<boolean>

  isPaneReplacing(worktreeId: string, tabId: string, leafId: string): boolean {
    return !!this.paneStarter().replacement(worktreeId, makePaneKey(tabId, leafId))
  }

  /** Only a drag waits. A worker or conversation still waiting for its first report needs this tab. */
  pendingPaneMove(worktreeId: string, tabId: string, leafId: string, ptyId: string | null) {
    const paneKey = makePaneKey(tabId, leafId)
    const starter = this.paneStarter()
    const owner = starter.replacement(worktreeId, paneKey)
    if (!owner) {
      return undefined
    }
    return withTimeout(owner.result, SPLIT_PANE_START_TIMEOUT_MS, null).then((pty) => {
      if (
        !pty ||
        (ptyId && ptyId !== owner.replaces && ptyId !== pty.id) ||
        this.isPtyStopRequested(pty.id) ||
        starter.replacement(worktreeId, paneKey) ||
        this.terminalWorkerRestartResume.holdsPane(paneKey) ||
        this.agentSessionResumeClaims.holdsPty(pty.id)
      ) {
        return null
      }
      return pty.id
    })
  }

  /** Stops the terminals a layout command replaces before its write; false keeps their bindings. */
  protected stopLayoutCommandTerminals(
    command: WindowLayoutCommand,
    ptyIds: readonly string[]
  ): boolean {
    if (
      (command.type === 'restartPane' || command.type === 'startPane') &&
      this.paneStarter().replacement(command.workspace, command.paneKey)
    ) {
      return false
    }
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
      const settleStop = this.markReplacedPaneStop(command, ptyId)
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
    if (command.type !== 'restartPane') {
      return this.ensureRestoredPaneStarted(pane, { byLayoutCommand: true })
    }
    const replacesPtyId = this.replacedCodexPtyIds.get(command)
    const started = this.ensureRestoredPaneStarted(pane, {
      byLayoutCommand: true,
      trackAsWindowStart: true,
      ...(replacesPtyId ? { replacesPtyId } : {})
    })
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

  /** A Restart's Codex replacement waits (bounded) for the stopped Codex's exit, then resumes on the
   *  selected account, as a window's replacing spawn does after its awaited stop. */
  protected override async startRestoredPaneTerminal(
    target: RestoredPane,
    plan: RestoredPaneStartPlan,
    { replacesPtyId, ...trigger }: RestoredPaneTrigger
  ): Promise<StartedPty> {
    // Codex's writer lock is per CODEX_HOME: only a certified exit lets it resume in another home.
    const exited =
      replacesPtyId !== undefined &&
      (await this.waitForPtyExitRecord(replacesPtyId, OBSERVED_EXIT_RECORD_WAIT_MS)) &&
      this.getPtyLivenessVerdict(replacesPtyId)?.status === 'exited'
    const releaseAccountRestart = exited
      ? armRuntimeCodexAccountRestart(makePaneKey(target.tabId, target.leafId), {
          resumeOnSelectedAccount: true
        })
      : undefined
    try {
      return await super.startRestoredPaneTerminal(target, plan, trigger)
    } finally {
      releaseAccountRestart?.()
    }
  }

  /** Call the result once with whether the stop landed. A Restart of a local terminal holds the
   *  pane's worker from the stop on, keyed to this process; a Codex one's replacement waits for its exit. */
  private markReplacedPaneStop(
    command: WindowLayoutCommand,
    ptyId: string
  ): (stopped: boolean) => void {
    const pty = this.ptysById.get(ptyId)
    const incarnationId = pty?.incarnationId ?? null
    // 'replaced': a late exit must leave the pane for the start that replaces this terminal.
    const settleStop = this.intentionalPtyStops.mark(ptyId, 'replaced', incarnationId)
    // Local only, as a resuming replacement's exit holds its worker and Codex homes are this host's.
    const restartedLocalPaneKey =
      command.type === 'restartPane' && pty?.connectionId === null ? command.paneKey : undefined
    const releaseWorker =
      restartedLocalPaneKey && pty?.incarnationId
        ? this.holdWorkerAcrossRestart(pty, pty.incarnationId, restartedLocalPaneKey)
        : undefined
    // Read before the kill, whose exit clears the pane's hook rows.
    const movesCodexAccount =
      restartedLocalPaneKey !== undefined &&
      pty !== undefined &&
      canMoveReplacementCodexAccount() &&
      this.paneResumesCodex(pty.worktreeId, restartedLocalPaneKey)
    return (stopped) => {
      if (!stopped) {
        releaseWorker?.()
      } else if (movesCodexAccount) {
        this.replacedCodexPtyIds.set(command, ptyId)
      }
      settleStop(stopped)
    }
  }

  /** Whether the pane's agent identity, the one its replacement resumes, is Codex. */
  private paneResumesCodex(worktreeId: string, paneKey: string): boolean {
    const saved =
      this.getWorkspaceSessionForWorktree(worktreeId)?.sleepingAgentSessionsByPaneKey?.[paneKey]
    return this.readPaneAgentIdentity(paneKey, saved)?.status.agentType === 'codex'
  }

  paneRestartDispatchId(paneKey: string) {
    if (isHostShuttingDown()) {
      return undefined
    }
    try {
      const db = this._orchestrationDb ?? this.getExistingOrchestrationDbForReceipts()
      return db?.getActiveDispatchForPane(paneKey)?.id ?? null
    } catch {
      // A dispatch visible at restart still vetoes the move.
      return null
    }
  }

  capturePaneRestartWorker(pane: AutomaticSwitchTerminalPane) {
    const { pty, paneKey } = pane
    return capturePaneRestartWorker(
      {
        db: () => this._orchestrationDb,
        handle: (id) => this.handleByPtyId.get(id),
        process: (id) => {
          const inc = this.ptysById.get(id)?.incarnationId
          return inc ? `${id}:${inc}` : null
        },
        replayAgentExit: () => this.observeWorkerAgentExit(paneKey),
        resume: this.terminalWorkerRestartResume,
        hold: (owner) =>
          pty.incarnationId
            ? this.holdWorkerAcrossRestart(pty, pty.incarnationId, paneKey, owner)
            : null
      },
      pane
    )
  }

  private holdWorkerAcrossRestart(
    pty: RuntimePtyWorktreeRecord,
    incarnationId: string,
    paneKey: string,
    owner?: PaneRestartOwner
  ): (() => void) | null | undefined {
    const { ptyId } = pty
    const db = this._orchestrationDb
    const known = this.handleByPtyId.get(ptyId)
    // Read before any handle is issued: most restarted panes run no worker.
    const dispatch = paneDispatch(db, known, paneKey)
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
        ),
      owner
    )
  }
}
