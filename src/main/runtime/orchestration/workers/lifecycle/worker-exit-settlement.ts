import {
  describeTerminalExitCause,
  isDeliberateTerminalExit,
  type TerminalExitCause
} from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { CLOSED_WORKER_GONE } from '../../../terminal/lifecycle/agent-exit-ending'
import { closeStoppedWorkerTerminals } from '../../../rpc/methods/orchestration/worker/release/worker-bound-terminal-close'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { matchesProcessIncarnation } from '../../terminal-authority/release/worker-terminal-process-liveness'
import type { AgentWorkersDeps } from '../agent-workers-contract'
import type { WorkerGone } from '../turn-stops/worker-presence-report'
import type { WorkerTurnStopReportDeps } from '../turn-stops/worker-turn-stop-report'
import {
  releaseEndedExternalWorkerTerminals,
  type TerminalExitFacts
} from './external-worker-terminal-exit'
import {
  observeRemoteWorkerExit,
  observeTerminalWorkerExit,
  type TerminalWorkerExit
} from './worker-exit-observation'

type EndedAgentSession = {
  error: string
  options?: TerminalWorkerExit['options']
  gone: Pick<WorkerGone, 'reason' | 'cause'>
  /** A start still deciding reports its own outcome; an agent in its pane before then may be another's. */
  startDecides?: true
}

type WorkerSurface = { handle: string; paneKey?: string }

/** Settles the Dispatch of a terminal worker whose process or agent ended, here or at its Run home. */
export class WorkerExitSettlement {
  constructor(
    private readonly deps: AgentWorkersDeps,
    private readonly reportDeps: WorkerTurnStopReportDeps
  ) {}

  /** A terminal's process exited. A restart that will run its agent again keeps the Dispatch open. */
  terminalExited(
    handle: string,
    paneKey: string | null,
    cause: TerminalExitCause,
    lastOutput?: string,
    facts: TerminalExitFacts = {}
  ): void {
    const db = this.deps.orchestration.openedDb
    if (!db) {
      return
    }
    const processIncarnation = this.deps.records.getTerminalProcessIncarnation(handle)
    const settle = (): void => {
      this.settleTerminal(db, { handle, paneKey, processIncarnation, cause, lastOutput, facts })
      releaseEndedExternalWorkerTerminals(db, facts, this.reportDeps.notify)
    }
    if (
      this.isProcessAccountedFor(db, handle, paneKey, facts.exited, settle) ||
      this.waitsForPane(db, handle, paneKey, processIncarnation, facts, settle)
    ) {
      return
    }
    settle()
  }

  /** The PTY's agent ended while its terminal may stay open. The process incarnation fences repeats
   *  of the same end. */
  agentEnded(ptyId: string, ending: EndedAgentSession): void {
    const db = this.deps.orchestration.openedDb
    if (!db) {
      return
    }
    const surfaces = this.surfacesOf(ptyId)
    const lastOutput = this.deps.output.readPtyLastOutput(ptyId)
    try {
      for (const { handle, paneKey } of surfaces) {
        if (
          handle !== undefined &&
          this.settleSurface(db, { handle, paneKey }, ending, lastOutput)
        ) {
          return
        }
      }
    } catch (error) {
      console.warn('[orchestration] failed to settle an ended agent session', ptyId, error)
    }
  }

  /** Whether a restart takes this exit, or the Dispatch already runs in another process. */
  private isProcessAccountedFor(
    db: OrchestrationDb,
    handle: string,
    paneKey: string | null,
    exited: TerminalExitFacts['exited'],
    settle: () => void
  ): boolean {
    // Without an incarnation (an older relay) the exited process cannot be told apart: fail as before.
    if (!exited?.incarnationId) {
      return false
    }
    const exitedProcess = `${exited.ptyId}:${exited.incarnationId}`
    return (
      this.deps.recovery().terminalWorkerRestartResume.takeLostProcessExit(exitedProcess, settle) ||
      this.movedToLiveTerminal(db, handle, paneKey, exited.ptyId)
    )
  }

  /** A live terminal took the handle over (a restart reusing it) and the Dispatch moved to it. */
  private movedToLiveTerminal(
    db: OrchestrationDb,
    handle: string,
    paneKey: string | null,
    exitedPtyId: string
  ): boolean {
    const { handles, ptysById } = this.deps.records
    const named = handles.get(handle)?.ptyId
    const taker = named && named !== exitedPtyId ? ptysById.get(named) : undefined
    if (!taker?.connected) {
      return false
    }
    const moved = db.dispatchLookup.getActiveDispatchForTerminal(
      handle,
      paneKey ?? undefined
    )?.process_incarnation
    return !!moved && matchesProcessIncarnation(taker.ptyId, taker.incarnationId, moved)
  }

  /** Its pane starts again in place (terminal host loss or restart-with-resume): the Dispatch waits for it. */
  private waitsForPane(
    db: OrchestrationDb,
    handle: string,
    paneKey: string | null,
    processIncarnation: string | null,
    { paneRespawning, replacedWithResume, hostCrashed, exited }: TerminalExitFacts,
    settle: () => void
  ): boolean {
    if (!paneKey || (!paneRespawning && !replacedWithResume && !hostCrashed)) {
      return false
    }
    const dispatch = db.dispatchLookup.getActiveDispatchForTerminal(handle, paneKey)
    if (!dispatch) {
      return false
    }
    const resume = this.deps.recovery().terminalWorkerRestartResume
    return hostCrashed
      ? resume.restartInPlace(dispatch.id, paneKey, processIncarnation, settle)
      : resume.holdInPlace(
          dispatch.id,
          paneKey,
          processIncarnation,
          settle,
          replacedWithResume && !paneRespawning
            ? { replaced: true }
            : { lostThisRun: this.ranThisRun(exited) }
        )
  }

  /** Whether this Orca run saw the process alive; saved state never fills either field. */
  private ranThisRun(exited: TerminalExitFacts['exited']): boolean {
    const seen = exited && this.deps.records.ptysById.get(exited.ptyId)
    return exited?.incarnationId
      ? seen?.incarnationId === exited.incarnationId
      : // A host that numbers no process: only its listing or attach reply sets the root, null included.
        seen?.adoptedRootProcess !== undefined
  }

  private settleTerminal(
    db: OrchestrationDb,
    exit: {
      handle: string
      paneKey: string | null
      processIncarnation: string | null
      cause: TerminalExitCause
      lastOutput: string | undefined
      facts: TerminalExitFacts
    }
  ): void {
    const { cause, lastOutput } = exit
    const error = describeTerminalExitCause(cause)
    this.report(db, {
      handle: exit.handle,
      paneKey: exit.paneKey ?? undefined,
      processIncarnation: exit.processIncarnation,
      error,
      options: { workerProcessExited: true, terminationReason: cause.kind },
      processExited: true,
      processDeathCertified: exit.facts.processDeathCertified === true,
      // A person closing the pane leaves the task unowned; any other end is the agent's exit.
      gone: isDeliberateTerminalExit(cause)
        ? { ...CLOSED_WORKER_GONE, lastOutput }
        : { reason: 'exited', cause: error, lastOutput }
    })
  }

  /** Every name the PTY's worker may be known by. */
  private surfacesOf(ptyId: string): { handle: string | undefined; paneKey?: string }[] {
    const { records } = this.deps
    return [
      ...records.getLeavesForPty(ptyId).map((leaf) => ({
        handle: records.handleByLeafKey.get(records.getLeafKey(leaf.tabId, leaf.leafId)),
        paneKey: records.makeRuntimePaneKey(leaf)
      })),
      // Pane identity survives handle reminting, as on the exit path.
      {
        handle: records.handleByPtyId.get(ptyId),
        paneKey: records.paneOfPty(records.ptysById.get(ptyId)).paneKey ?? undefined
      }
    ]
  }

  /** Returns whether the ended agent needs no other surface looked at. */
  private settleSurface(
    db: OrchestrationDb,
    { handle, paneKey }: WorkerSurface,
    ending: EndedAgentSession,
    lastOutput: string | undefined
  ): boolean {
    if (this.isStartStillDeciding(db, { handle, paneKey }, ending)) {
      return true
    }
    return this.report(db, {
      handle,
      paneKey,
      processIncarnation: this.deps.records.getTerminalProcessIncarnation(handle),
      error: ending.error,
      // The terminal and worktree stay up for inspection; workerProcessExited bypasses the active-worker guard for this ended session.
      options: { workerProcessExited: true, ...ending.options },
      processExited: false,
      gone: { ...ending.gone, lastOutput }
    })
  }

  private isStartStillDeciding(
    db: OrchestrationDb,
    { handle, paneKey }: WorkerSurface,
    ending: EndedAgentSession
  ): boolean {
    const active = db.dispatchLookup.getActiveDispatchForTerminal(handle, paneKey)
    const attachment = paneKey
      ? db.remoteStops.findActiveRemoteAttachmentForPane(paneKey)
      : undefined
    const state = active
      ? db.workerDispatches.getWorkerDispatch(active.id)?.state
      : attachment?.state
    return (
      ending.startDecides === true &&
      (state === 'starting' ||
        state === 'start_unknown' ||
        (!!active && this.deps.recovery().terminalWorkerRestartResume.deferAgentExit(active.id)))
    )
  }

  /** Reports to the coordinator here, or at the worker's Run home when no Dispatch here ran on the
   *  surface; returns whether one here did. */
  private report(db: OrchestrationDb, exit: TerminalWorkerExit): boolean {
    const { runtimeId, service } = this.deps.host
    const settledHere = observeTerminalWorkerExit(db, runtimeId, exit, {
      ...this.reportDeps,
      closeStoppedWorkerTerminals: (dispatchId) =>
        void closeStoppedWorkerTerminals(service, db, dispatchId)
    })
    const { handle, paneKey, processIncarnation, gone } = exit
    if (!settledHere && paneKey) {
      observeRemoteWorkerExit(db, { handle, paneKey, processIncarnation, gone }, this.reportDeps)
    }
    return settledHere
  }
}
