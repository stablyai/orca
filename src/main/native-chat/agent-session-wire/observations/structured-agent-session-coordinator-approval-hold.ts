// Hold the person's alert for a worker approval while the live coordinator it was mailed to may answer it.

import type { StructuredAttentionState } from '../../../../shared/agent-session/view/agent-session-attention'

const ROUTING_CAP_MS = 1_000
const COORDINATOR_ANSWER_CAP_MS = 60_000

/** The live coordinator that may answer an approval: a chat's session, or null for a terminal. */
export type ApprovalCoordinator = { sessionId: string | null }

type ApprovalHold = {
  promptId: string
  alert: () => void
  timer?: ReturnType<typeof setTimeout>
  coordinatorSessionId: string | null
}

/** One hold per worker chat: only a chat's sole pending prompt is held. */
export class CoordinatorApprovalHolds {
  private readonly holds = new Map<string, ApprovalHold>()

  start(
    { sessionId, promptId }: { sessionId: string; promptId: string },
    routed: Promise<ApprovalCoordinator | null>,
    alert: () => void
  ): void {
    this.cancel(sessionId)
    const hold: ApprovalHold = { promptId, alert, coordinatorSessionId: null }
    this.holds.set(sessionId, hold)
    this.releaseAfter(sessionId, hold, ROUTING_CAP_MS)
    void routed.then(
      (coordinator) => {
        if (!coordinator) {
          this.release(sessionId, hold)
        } else if (this.holds.get(sessionId) === hold) {
          hold.coordinatorSessionId = coordinator.sessionId
          this.releaseAfter(sessionId, hold, COORDINATOR_ANSWER_CAP_MS)
        }
      },
      () => this.release(sessionId, hold)
    )
  }

  settle({ sessionId, pendingPromptIds }: StructuredAttentionState): void {
    const hold = this.holds.get(sessionId)
    if (hold && !pendingPromptIds.includes(hold.promptId)) {
      this.cancel(sessionId)
    }
  }

  /** A closed worker needs no answer; a closed coordinator gives none. */
  closed(sessionId: string): void {
    this.cancel(sessionId)
    for (const [workerSessionId, hold] of this.holds) {
      if (hold.coordinatorSessionId === sessionId) {
        this.release(workerSessionId, hold)
      }
    }
  }

  cancel(sessionId: string): void {
    clearTimeout(this.holds.get(sessionId)?.timer)
    this.holds.delete(sessionId)
  }

  /** The host is stopping; a reopened chat does not alert for an approval it already had. */
  releaseAll(): void {
    this.holds.forEach((hold, sessionId) => this.release(sessionId, hold))
  }

  private releaseAfter(sessionId: string, hold: ApprovalHold, delayMs: number): void {
    clearTimeout(hold.timer)
    hold.timer = setTimeout(() => this.release(sessionId, hold), delayMs)
    hold.timer.unref?.()
  }

  private release(sessionId: string, hold: ApprovalHold): void {
    if (this.holds.get(sessionId) === hold) {
      this.cancel(sessionId)
      hold.alert()
    }
  }
}
