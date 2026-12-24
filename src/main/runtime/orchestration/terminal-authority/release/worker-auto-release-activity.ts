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

/** Terminal turns suspend the countdown. Chats keep a retry deadline until they report rest. */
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
    const working = chatStatusInTurn(summary.status)
    const wasWorking = this.chatWorking.get(summary.sessionId)
    if (wasWorking === working) {
      return
    }
    this.chatWorking.set(summary.sessionId, working)
    // A chat can exit without another summary. The deadline checks the live turn before claiming.
    if (working) {
      return
    }
    const db = this.getDb()
    if (!db?.hasAnyArmedWorkerTerminalAutoRelease()) {
      return
    }
    const paneKey = resolveStructuredWorkerIdentityForSession(summary.sessionId, db)?.paneKey
    if (paneKey) {
      this.apply(paneKey, false, wasWorking === true)
    }
  }

  private apply(paneKey: string, working: boolean, resetRetry = false): void {
    try {
      const db = this.getDb()
      if (!db?.hasArmedWorkerTerminalAutoReleaseForPane(paneKey)) {
        return
      }
      if (working) {
        db.suspendWorkerTerminalAutoRelease(paneKey)
      } else {
        // A reported rest gets the full grace period even when a retry was already scheduled.
        db.restartWorkerTerminalAutoRelease(paneKey, Date.now(), resetRetry)
      }
    } catch (error) {
      console.warn('[orchestration] worker auto-release activity update failed', error)
    }
  }
}
