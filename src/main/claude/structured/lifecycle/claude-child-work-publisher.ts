// A wake and a queued answer can each expire without another provider frame.

import type {
  ClaudeSession,
  ClaudeStructuredSessionAdapterDeps
} from '../claude-structured-session-state'
import { drainClaudeChildWork } from '../../child-work/claude-child-work-evidence'
import { ClaudeChildWakeExpiryTimers } from './claude-child-wake-expiry-timers'

type ChildWorkSession = Pick<ClaudeSession, 'translator' | 'childWork' | 'prompts' | 'events'>
type PublisherDeps = Pick<ClaudeStructuredSessionAdapterDeps, 'now' | 'onChildWorkEvidence'>

/** Publish child records after the frame's journal rows and parent record. */
export class ClaudeChildWorkPublisher {
  private readonly timers: ClaudeChildWakeExpiryTimers

  constructor(
    private readonly deps: PublisherDeps,
    private readonly session: (sessionId: string) => ChildWorkSession | undefined
  ) {
    this.timers = new ClaudeChildWakeExpiryTimers((sessionId) => this.publish(sessionId))
  }

  publish(
    sessionId: string,
    session: ChildWorkSession | null | undefined = this.session(sessionId),
    message: Record<string, unknown> | null = null
  ): void {
    const evidence = drainClaudeChildWork(session, message, this.deps.now?.() ?? Date.now())
    const answers = session?.translator?.taskAnswers.takeChange(evidence)
    if (answers || evidence.length > 0) {
      this.deps.onChildWorkEvidence?.(sessionId, evidence, session?.events, answers)
    }
    if (session) {
      this.scheduleExpiry(sessionId, session)
    }
  }

  close(sessionId: string): void {
    this.timers.clear(sessionId)
  }

  closeAll(): void {
    this.timers.clearAll()
  }

  private scheduleExpiry(sessionId: string, session: ChildWorkSession): void {
    const wake = session.childWork.wakeExpiryAt()
    const reply = session.translator?.taskAnswers.expiry
    const expiry = wake === undefined || (reply !== undefined && reply < wake) ? reply : wake
    const due = this.timers.arm(sessionId, expiry, performance.now())
    if (due) {
      this.publish(sessionId, session)
    }
  }
}
