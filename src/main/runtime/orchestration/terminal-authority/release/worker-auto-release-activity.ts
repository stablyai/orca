import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { AgentPhase } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import { resolveStructuredWorkerIdentityForSession } from '../structured-sessions/structured-worker-authority'
import type { OrchestrationDb } from '../../db/orchestration-db'

// A turn waiting on the user (approval or question) has not finished, so it holds the countdown like working.
export function terminalPhaseInTurn(phase: AgentPhase | undefined): boolean {
  return phase === 'working' || phase === 'needs-you'
}

export function chatStatusInTurn(status: AgentSessionStatusSummary['status'] | undefined): boolean {
  return status === 'working' || status === 'attention'
}

/** A finished worker's countdown runs only while its agent rests: a turn suspends it, the next rest restarts it. */
export class WorkerAutoReleaseActivity {
  private readonly chatWorking = new Map<string, boolean>()

  constructor(private readonly getDb: () => OrchestrationDb | null) {}

  observePane(change: AgentPaneChange): void {
    // Every hook event is 'observed'; only phase moves (and seeds) change whether the agent works.
    if (change.kind !== 'observed') {
      this.apply(
        change.paneKey,
        terminalPhaseInTurn(change.kind === 'moved' ? change.to : change.phase)
      )
    }
  }

  observeChat(summary: Pick<AgentSessionStatusSummary, 'sessionId' | 'status'>): void {
    const db = this.getDb()
    if (!db?.hasAnyArmedWorkerTerminalAutoRelease()) {
      if (this.chatWorking.size > 0) {
        this.chatWorking.clear()
      }
      return
    }
    const working = chatStatusInTurn(summary.status)
    if (this.chatWorking.get(summary.sessionId) === working) {
      return
    }
    const paneKey = resolveStructuredWorkerIdentityForSession(summary.sessionId, db)?.paneKey
    if (!paneKey || !db.hasArmedWorkerTerminalAutoReleaseForPane(paneKey)) {
      this.chatWorking.delete(summary.sessionId)
      return
    }
    this.chatWorking.set(summary.sessionId, working)
    this.apply(paneKey, working)
  }

  private apply(paneKey: string, working: boolean): void {
    try {
      const db = this.getDb()
      if (!db?.hasArmedWorkerTerminalAutoReleaseForPane(paneKey)) {
        return
      }
      if (working) {
        db.suspendWorkerTerminalAutoRelease(paneKey)
      } else {
        db.restartWorkerTerminalAutoRelease(paneKey)
      }
    } catch (error) {
      console.warn('[orchestration] worker auto-release activity update failed', error)
    }
  }
}
