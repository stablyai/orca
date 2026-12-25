// Child-work evidence reaches the host after the frame's journal rows, and a held wake expires with
// no frame at all, so the row is restated on a timer once its lease runs out.

import type { ClaudeSession } from '../claude-structured-session-state'
import type { StructuredAgentSessionChildWorkProducer } from '../../../native-chat/agent-session-wire/observations/structured-agent-session-subagent-rows'
import type { AgentChildWorkEvidence } from '../../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { drainClaudeChildWork } from '../../child-work/claude-child-work-evidence'
import { ClaudeChildWakeExpiryTimers } from './claude-child-wake-expiry-timers'

export type ClaudeChildWorkUpdates = {
  onBackgroundTasksChanged?: (sessionId: string) => void
  /** Delivered after journaling; producer writes corrections to the reporting child's rows. */
  onChildWorkEvidence?: (
    sessionId: string,
    evidence: AgentChildWorkEvidence[],
    producer?: StructuredAgentSessionChildWorkProducer
  ) => void
}

type PublisherDeps = ClaudeChildWorkUpdates & { now?: () => number }

/** Publish child records after the frame's journal rows and parent record. */
export class ClaudeChildWorkPublisher {
  private readonly timers: ClaudeChildWakeExpiryTimers

  constructor(
    private readonly deps: PublisherDeps,
    private readonly session: (sessionId: string) => ClaudeSession | undefined
  ) {
    this.timers = new ClaudeChildWakeExpiryTimers((sessionId) => this.publish(sessionId))
  }

  publish(
    sessionId: string,
    session: ClaudeSession | null | undefined = this.session(sessionId),
    message: Record<string, unknown> | null = null
  ): void {
    const evidence = drainClaudeChildWork(session, message, this.deps.now?.() ?? Date.now())
    if (evidence.length > 0) {
      this.deps.onChildWorkEvidence?.(sessionId, evidence, session?.events)
    }
    if (session) {
      this.restateDueWokenRow(sessionId, session)
    }
  }

  close(sessionId: string): void {
    this.timers.clear(sessionId)
  }

  closeAll(): void {
    this.timers.clearAll()
  }

  private restateDueWokenRow(sessionId: string, session: ClaudeSession): void {
    const expiry = session.childWork.wakeExpiryAt()
    const due = this.timers.arm(sessionId, expiry, performance.now())
    if (due) {
      this.publish(sessionId, session)
    }
  }
}
