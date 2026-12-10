import type { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import { isAgentPaneIdlePhase } from './automatic-pane-move'
import { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'

/** An account switch never restarts a dispatched worker mid-turn: that would cut the turn its
 *  Dispatch waits on. Such a pane moves when the turn ends, once its coordinator has the stop.
 *  Only a hook row proves that end; a title can clear mid-turn, and reports no stop. */
export abstract class OrcaRuntimeWithWorkerTurnEndPaneMove extends OrcaRuntimeWithRestartAgentPaneInPlace {
  abstract readonly agentTransitions: Pick<AgentTransitionDetector, 'subscribe' | 'phaseOf'>
  private readonly movesAtWorkerTurnEnd = new Map<string, (ended: boolean) => void>()
  private watchesWorkerTurnEnds = false

  /** True when `pty` runs a dispatched worker mid-turn: `move` then runs once the pane rests, told
   *  whether its turn is known to have ended. */
  protected moveAtWorkerTurnEnd(
    pty: RuntimePtyWorktreeRecord,
    move: (ended: boolean) => void
  ): boolean {
    const paneKey = this.paneOfPty(pty).paneKey
    const handle = this.handleByPtyId.get(pty.ptyId)
    const db = this._orchestrationDb
    if (
      !paneKey ||
      !handle ||
      isAgentPaneIdlePhase(this.agentTransitions.phaseOf(paneKey)) ||
      !(
        db?.getActiveDispatchForTerminal(handle, paneKey) ??
        db?.findActiveRemoteAttachmentForPane(paneKey)
      )
    ) {
      return false
    }
    this.movesAtWorkerTurnEnd.set(paneKey, move)
    if (!this.watchesWorkerTurnEnds) {
      this.watchesWorkerTurnEnds = true
      this.agentTransitions.subscribe((change) => {
        const waiting = this.movesAtWorkerTurnEnd.get(change.paneKey)
        if (!waiting || !isAgentPaneIdlePhase(change.kind === 'moved' ? change.to : change.phase)) {
          return
        }
        this.movesAtWorkerTurnEnd.delete(change.paneKey)
        const fromHookRow =
          change.kind === 'observed'
            ? change.workspace !== null
            : change.kind === 'seeded' && !change.fromTitle
        if (!fromHookRow) {
          waiting(false)
          return
        }
        // The restart ends the process a stop report is fenced to: the report goes out first.
        void this.terminalWorkerTurnStops
          .reportRestingPane(change.paneKey)
          .catch(() => undefined)
          .then(() => waiting(true))
      })
    }
    return true
  }
}
