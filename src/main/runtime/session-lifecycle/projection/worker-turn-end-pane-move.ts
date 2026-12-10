import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'

/** An account switch never restarts a dispatched worker mid-turn: that would cut the turn its
 *  Dispatch waits on. Such a pane moves when the turn ends, once its coordinator has the stop. */
export abstract class OrcaRuntimeWithWorkerTurnEndPaneMove extends OrcaRuntimeWithRestartAgentPaneInPlace {
  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe' | 'phaseOf'>
  /** By pane: takes that pane's queued move, once. */
  private readonly movesAtWorkerTurnEnd = new Map<string, () => () => void>()
  private watchesWorkerTurnEnds = false

  /** True when `pty` runs a dispatched worker not known to be between turns: `move` then runs after
   *  its turn's end, or after the terminal's exit, when it finds nothing left to restart. */
  protected moveAtWorkerTurnEnd(pty: RuntimePtyWorktreeRecord, move: () => void): boolean {
    const paneKey = this.paneOfPty(pty).paneKey
    const handle = this.handleByPtyId.get(pty.ptyId)
    const db = this._orchestrationDb
    if (
      !paneKey ||
      !handle ||
      this.betweenTurns(paneKey) ||
      !(
        db?.getActiveDispatchForTerminal(handle, paneKey) ??
        db?.findActiveRemoteAttachmentForPane(paneKey)
      )
    ) {
      return false
    }
    let exited = false
    const releaseExit = this.subscribeToPtyExit(pty.ptyId, () => {
      exited = true
      this.movesAtWorkerTurnEnd.get(paneKey)?.()()
    })
    if (exited) {
      return false
    }
    this.movesAtWorkerTurnEnd.set(paneKey, () => {
      this.movesAtWorkerTurnEnd.delete(paneKey)
      releaseExit()
      return move
    })
    if (!this.watchesWorkerTurnEnds) {
      this.watchesWorkerTurnEnds = true
      this.agentTransitions.subscribe((change) => {
        const take = this.movesAtWorkerTurnEnd.get(change.paneKey)
        const phase = change.kind === 'moved' ? change.to : change.phase
        // A rest no hook row stands behind can be a title its timer cleared mid-turn: the move waits on.
        const ended =
          phase === 'done' ||
          (phase === 'rest' && change.kind === 'observed' && change.workspace !== null)
        if (take && ended) {
          // The restart ends the process a stop report is fenced to: the report goes out first.
          void this.terminalWorkerTurnStops
            .reportRestingPane(change.paneKey)
            .catch(() => undefined)
            .then(take())
        }
      })
    }
    return true
  }

  /** A rest no hook row stands behind can be a title its timer cleared mid-turn. */
  private betweenTurns(paneKey: string): boolean {
    const phase = this.agentTransitions.phaseOf(paneKey)
    const rows = this.getAgentStatusSnapshotForPaneFn?.(paneKey) ?? []
    return phase === 'done' || (phase === 'rest' && rows.some((row) => !row.providerSessionOnly))
  }
}
