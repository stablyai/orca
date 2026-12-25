import type { AgentPaneChange } from '../../../../agent-hooks/observations/agent-transition-detector'
import type { AgentPhase } from '../../../../../shared/agent-status/lifecycle/agent-transitions'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveStructuredWorkerIdentityForSession } from '../structured-sessions/structured-worker-authority'
import type { OrchestrationDb } from '../../db/orchestration-db'

// A turn waiting on the user (approval or question) has not finished, so it holds the countdown like working.
export function terminalPhaseInTurn(phase: AgentPhase | undefined): boolean {
  return phase === 'working' || phase === 'needs-you'
}

export function chatStatusInTurn(status: AgentSessionStatusSummary['status'] | undefined): boolean {
  return status === 'working' || status === 'attention'
}

/** A closed chat keeps the last status it published, so only an open one can be in a turn. */
export function openChatInTurn(sessionId: string): boolean {
  const host = getStructuredAgentSessionHost()
  return (
    host?.hasSession(sessionId) === true &&
    chatStatusInTurn(host.readStatusSummary(sessionId)?.status)
  )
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
    const working = chatStatusInTurn(summary.status)
    if (this.chatWorking.get(summary.sessionId) !== working) {
      this.applyToChat(summary.sessionId, working)
    }
  }

  /** The rest its status cannot tell: the chat closed, or work that refused its close ended while it read idle. */
  observeChatRest(sessionId: string): void {
    if (!openChatInTurn(sessionId)) {
      this.applyToChat(sessionId, false)
    }
  }

  private applyToChat(sessionId: string, working: boolean): void {
    this.chatWorking.set(sessionId, working)
    try {
      const db = this.getDb()
      if (!db?.terminalAutoRelease.hasAnyArmedWorkerTerminalAutoRelease()) {
        return
      }
      const paneKey = resolveStructuredWorkerIdentityForSession(sessionId, db)?.paneKey
      if (paneKey) {
        this.apply(paneKey, working)
      }
    } catch (error) {
      console.warn('[orchestration] worker auto-release activity update failed', error)
    }
  }

  private apply(paneKey: string, working: boolean): void {
    try {
      const db = this.getDb()
      if (!db?.terminalAutoRelease.hasArmedWorkerTerminalAutoReleaseForPane(paneKey)) {
        return
      }
      if (working) {
        db.terminalAutoRelease.suspendWorkerTerminalAutoRelease(paneKey)
      } else {
        db.terminalAutoRelease.restartWorkerTerminalAutoRelease(paneKey)
      }
    } catch (error) {
      console.warn('[orchestration] worker auto-release activity update failed', error)
    }
  }
}
