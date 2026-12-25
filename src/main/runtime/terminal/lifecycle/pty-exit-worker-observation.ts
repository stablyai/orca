import { OrcaRuntimeWithHasRecentTerminalOutputPath } from '../output/terminal-output-path'
import { PtyExitFacts } from './pty-exit-facts'
import { PtyExitListeners } from './pty-exit-listeners'
import { TerminalWorkerModelWait } from './terminal-worker-model-wait'
import type { TerminalModelWait } from '../../../agent-hooks/server/terminal-model-waits'
import type { RuntimeTerminalResolvePane } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  type TerminalExitCause,
  describeTerminalExitCause,
  isDeliberateTerminalExit
} from '../../../../shared/terminal/pty/lifecycle/terminal-exit-cause'
import { terminalLastOutput } from '../output/tail/terminal-tail-read'
import {
  observeRemoteWorkerExit,
  observeTerminalWorkerExit,
  type TerminalWorkerExit
} from '../../orchestration/workers/lifecycle/worker-exit-observation'
import {
  releaseEndedExternalWorkerTerminals,
  type TerminalExitFacts
} from '../../orchestration/workers/lifecycle/external-worker-terminal-exit'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type { WorkerGone } from '../../orchestration/workers/turn-stops/worker-presence-report'
import { CoordinatorPaneRetirement } from './coordinator-pane-retirement'
import { agentExitEnding, CLOSED_WORKER_GONE } from './agent-exit-ending'
import { matchesProcessIncarnation } from '../../orchestration/terminal-authority/release/worker-terminal-process-liveness'

/** A worker's terminal ending or losing its agent, told to the Dispatch it runs. */
export abstract class RuntimePtyExitWorkerObservation extends OrcaRuntimeWithHasRecentTerminalOutputPath {
  abstract resolveTerminalPane(paneKey: string): RuntimeTerminalResolvePane

  protected readonly ptyExitFacts = new PtyExitFacts(
    {
      getStore: () => this.store,
      resolveTerminalPane: (paneKey) => this.resolveTerminalPane(paneKey),
      paneOf: (pty) => this.paneOfPty(pty),
      tryGetSessionHostId: (worktreeId) => this.tryGetWorkspaceSessionHostIdForWorktree(worktreeId)
    },
    this.intentionalPtyStops
  )

  readonly coordinatorPanes = new CoordinatorPaneRetirement(
    {
      getExistingDb: () => this.getExistingOrchestrationDb(),
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      getLeaves: () => this.leaves.values(),
      getProviderSessionRows: () => this.getAgentProviderSessionRows()
    },
    this.ptyExitFacts
  )

  protected readonly ptyExitListeners = new PtyExitListeners({
    hasRecord: (ptyId) => this.ptysById.has(ptyId),
    isKnownExited: (ptyId) => this.isPtyKnownExited(ptyId),
    getLifecycleGeneration: (ptyId) => this.getPtyLifecycleGeneration(ptyId)
  })

  private readonly terminalWorkerModelWait = new TerminalWorkerModelWait({
    getDb: () => this._orchestrationDb,
    getTerminalHandleForPaneKey: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
    resolvePtyId: (handle) => this.resolveLeafForHandle(handle)?.ptyId,
    readLogicalScreenLines: (ptyId) => this.terminalScreens.readLogicalLines(ptyId),
    reportDeps: this.workerTurnStopReportDeps
  })

  observeWorkerModelWait(paneKey: string, wait: TerminalModelWait): Promise<boolean> {
    return this.terminalWorkerModelWait.observe(paneKey, wait)
  }

  /** Proven agent exits deferred while an in-place replacement stop is in flight, replayed if the stop fails. */
  private readonly deferredAgentExitPaneByPtyId = new Map<string, string>()

  protected onPtyStopSettled(ptyId: string, stopped: boolean): void {
    this.openCodeRunLifetime.onStopSettled(ptyId, stopped)
    this.commandCodeCompletion.onStopSettled(ptyId, stopped)
    const paneKey = this.deferredAgentExitPaneByPtyId.get(ptyId)
    if (!paneKey) {
      return
    }
    this.deferredAgentExitPaneByPtyId.delete(ptyId)
    if (!stopped) {
      this.observeWorkerAgentExit(paneKey)
    }
  }

  protected clearDeferredWorkerAgentExit(ptyId: string): void {
    this.deferredAgentExitPaneByPtyId.delete(ptyId)
  }
  /** Observe exits here, so a Dispatch settles without waiting for coordinator polling. */
  protected failActiveDispatchOnExit(
    handle: string,
    paneKey: string | null,
    cause: TerminalExitCause,
    lastOutput?: string,
    options: TerminalExitFacts = {}
  ): void {
    const db = this._orchestrationDb
    if (!db) {
      return
    }
    const processIncarnation = this.getTerminalProcessIncarnation(handle)
    const fail = (): void => {
      this.observeWorkerTerminalExit(
        db,
        handle,
        paneKey,
        processIncarnation,
        cause,
        lastOutput,
        options.processDeathCertified === true
      )
      releaseEndedExternalWorkerTerminals(db, options, this.workerTurnStopReportDeps.notify)
    }
    const { exited } = options
    // Without an incarnation (an older relay) the exited process cannot be told apart: fail as before.
    if (exited?.incarnationId) {
      const exitedProcess = `${exited.ptyId}:${exited.incarnationId}`
      if (this.terminalWorkerRestartResume.takeLostProcessExit(exitedProcess, fail)) {
        return
      }
      // A live terminal took the handle over (a restart reusing it) and the Dispatch moved to it.
      const named = this.handles.get(handle)?.ptyId
      const taker = named && named !== exited.ptyId ? this.ptysById.get(named) : undefined
      const moved =
        taker?.connected &&
        db.getActiveDispatchForTerminal(handle, paneKey ?? undefined)?.process_incarnation
      if (taker && moved && matchesProcessIncarnation(taker.ptyId, taker.incarnationId, moved)) {
        return
      }
    }
    // Its pane is starting again in place (daemon loss or restart-with-resume): the Dispatch waits for it.
    const respawning = (options.paneRespawning || options.replacedWithResume) && paneKey
    const dispatch = respawning ? db.getActiveDispatchForTerminal(handle, paneKey) : undefined
    if (
      respawning &&
      dispatch &&
      this.terminalWorkerRestartResume.holdInPlace(
        dispatch.id,
        respawning,
        processIncarnation,
        fail,
        options.replacedWithResume && !options.paneRespawning ? { replaced: true } : undefined
      )
    ) {
      return
    }
    fail()
  }

  private observeWorkerTerminalExit(
    db: OrchestrationDb,
    handle: string,
    paneKey: string | null,
    processIncarnation: string | null,
    cause: TerminalExitCause,
    lastOutput: string | undefined,
    processDeathCertified: boolean
  ): void {
    const errorContext = describeTerminalExitCause(cause)
    // A person closing the pane leaves the task unowned; any other end is the agent's exit.
    const gone = isDeliberateTerminalExit(cause)
      ? { ...CLOSED_WORKER_GONE, lastOutput }
      : { reason: 'exited' as const, cause: errorContext, lastOutput }
    const settledLocally = observeTerminalWorkerExit(
      db,
      this.getRuntimeId(),
      {
        handle,
        paneKey: paneKey ?? undefined,
        processIncarnation,
        error: errorContext,
        options: { workerProcessExited: true, terminationReason: cause.kind },
        processExited: true,
        processDeathCertified,
        gone
      },
      this.workerTurnStopReportDeps
    )
    if (!settledLocally && paneKey) {
      observeRemoteWorkerExit(
        db,
        { handle, paneKey, processIncarnation, gone },
        this.workerTurnStopReportDeps
      )
    }
  }

  /** Codex outlives a failed reconnect, so no PTY exit will ever settle its dispatch (#24791). */
  protected settleLostAgentSession(ptyId: string): void {
    const reason = 'Codex lost its app-server and could not reconnect; relaunch Codex to continue'
    this.settleEndedAgentSession(ptyId, {
      error: reason,
      options: { workerStage: 'agent_session_lost' },
      gone: { reason: 'lost', cause: `${reason}; its terminal is still open for inspection` }
    })
  }

  /** A pane's agent whose end the hook server proved (its process gone, its shell alone, or its
   *  own end hook) while its terminal stays open, so no PTY exit will tell its Dispatch. */
  observeWorkerAgentExit(paneKey: string): void {
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? this.resolveLeafForHandle(handle)?.ptyId : undefined
    if (!ptyId) {
      return
    }
    const pty = this.ptysById.get(ptyId)
    const stops = this.intentionalPtyStops.claimExit(ptyId, pty?.incarnationId)
    if (stops.includes('replaced-resume')) {
      if (this.intentionalPtyStops.isKindInFlight(ptyId, 'replaced-resume')) {
        this.deferredAgentExitPaneByPtyId.set(ptyId, paneKey)
      }
      return
    }
    this.retireStatusAfterProvenAgentExit(ptyId)
    void this.clearAgentTitleAtShell(ptyId)
    // Closing a terminal ends its agent before the PTY exits, and that is still the close.
    const closed =
      this.stopRequestedPtyIds.has(ptyId) && !this.ptyExitFacts.stoppedUnasked(stops, pty)
    this.settleEndedAgentSession(ptyId, {
      ...agentExitEnding(closed),
      startDecides: true
    })
  }

  /** A foreground read taken while the agent was still quitting restored the status its cleared
   *  title had dropped; with the end proven, a title that reads as no agent drops it again. */
  private retireStatusAfterProvenAgentExit(ptyId: string): void {
    const pty = this.ptysById.get(ptyId)
    const entry = this.ptyTitleTrackersByPtyId.get(ptyId)
    const title = entry?.lastTitle
    if (!pty || !entry || !title || pty.lastAgentStatus === null) {
      return
    }
    const raw = pty.titleDisplayClear?.title ?? title.raw
    if (this.classifyPtyTitleStatus(ptyId, raw) !== null) {
      return
    }
    entry.tracker.forgetAgentStatus()
    if (this.applyTrackedPtyTitle(ptyId, raw, title.normalized, undefined, { statusOnly: true })) {
      this.mobileSessionTabsAgentStatusHeartbeat.observeSemanticTitle(ptyId)
      this.touchMobileSessionSnapshotsForPty(ptyId)
    }
  }

  /** Settles the one Dispatch the PTY's worker runs, here or at its Run home; the process
   *  incarnation fences repeats of the same end. */
  private settleEndedAgentSession(
    ptyId: string,
    ending: {
      error: string
      options?: TerminalWorkerExit['options']
      gone: Pick<WorkerGone, 'reason' | 'cause'>
      /** A start still deciding reports its own outcome; an agent in its pane before then may be another's. */
      startDecides?: true
    }
  ): void {
    const db = this._orchestrationDb
    if (!db) {
      return
    }
    const surfaces: { handle: string | undefined; paneKey?: string }[] = [
      ...this.getLeavesForPty(ptyId).map((leaf) => ({
        handle: this.handleByLeafKey.get(this.getLeafKey(leaf.tabId, leaf.leafId)),
        paneKey: this.makeRuntimePaneKey(leaf)
      })),
      // Pane identity survives handle reminting, as on the exit path.
      {
        handle: this.handleByPtyId.get(ptyId),
        paneKey: this.paneOfPty(this.ptysById.get(ptyId)).paneKey ?? undefined
      }
    ]
    const lastOutput = this.readPtyLastOutput(ptyId)
    try {
      for (const { handle, paneKey } of surfaces) {
        if (handle === undefined) {
          continue
        }
        const active = db.getActiveDispatchForTerminal(handle, paneKey)
        const attachment = paneKey ? db.findActiveRemoteAttachmentForPane(paneKey) : undefined
        const state = active ? db.getWorkerDispatch(active.id)?.state : attachment?.state
        if (
          ending.startDecides &&
          (state === 'starting' ||
            state === 'start_unknown' ||
            (active && this.terminalWorkerRestartResume.deferAgentExit(active.id)))
        ) {
          return
        }
        const processIncarnation = this.getTerminalProcessIncarnation(handle)
        const gone = { ...ending.gone, lastOutput }
        const settled = observeTerminalWorkerExit(
          db,
          this.getRuntimeId(),
          {
            handle,
            paneKey,
            processIncarnation,
            error: ending.error,
            // The terminal and worktree stay up for inspection; workerProcessExited bypasses the active-worker guard for this ended session.
            options: { workerProcessExited: true, ...ending.options },
            processExited: false,
            gone
          },
          this.workerTurnStopReportDeps
        )
        if (settled) {
          return
        }
        if (paneKey) {
          observeRemoteWorkerExit(
            db,
            { handle, paneKey, processIncarnation, gone },
            this.workerTurnStopReportDeps
          )
        }
      }
    } catch (error) {
      console.warn('[orchestration] failed to settle an ended agent session', ptyId, error)
    }
  }

  /** The PTY's last lines, read while its record exists: an exit prunes it before any async read. */
  protected readPtyLastOutput(ptyId: string | null | undefined): string | undefined {
    return terminalLastOutput(ptyId ? this.ptysById.get(ptyId) : undefined)
  }
}
