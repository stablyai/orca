import { nativeChatBackgroundWaitActivity } from '../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { SessionUpdate } from '../generated/acp-protocol.generated'
import type { AcpToolTimeline } from './acp-tool-timeline'

/** The turn's activity while its prompt stays open only for in-turn background tasks (#66112). */
export class AcpBackgroundWait {
  private waiting?: { turn: string; count: number }

  constructor(private readonly tools: AcpToolTimeline) {}

  /** The wait after a standard update's own events. */
  observe(update: SessionUpdate, turn: string | undefined): ProviderTimelineEvent[] {
    if (update.sessionUpdate === 'usage_update' && turn !== undefined) {
      return this.stepEnded(turn)
    }
    return update.sessionUpdate === 'tool_call_update' ? this.recount() : []
  }

  /** A model step ended: the turn waits when no foreground call runs and its live tasks remain. */
  private stepEnded(turn: string): ProviderTimelineEvent[] {
    return this.tools.running(turn) ? this.resumed() : this.show(turn)
  }

  /** The model produced output again. */
  resumed(): ProviderTimelineEvent[] {
    if (this.waiting === undefined) {
      return []
    }
    this.waiting = undefined
    return [{ type: 'activity', text: null }]
  }

  /** A background task reported; the wait follows its turn's live count. */
  private recount(): ProviderTimelineEvent[] {
    return this.waiting ? this.show(this.waiting.turn) : []
  }

  private show(turn: string): ProviderTimelineEvent[] {
    const count = this.tools.backgrounded.liveInTurnCount(turn)
    if (count === 0) {
      return this.resumed()
    }
    if (this.waiting?.turn === turn && this.waiting.count === count) {
      return []
    }
    this.waiting = { turn, count }
    return [{ type: 'activity', text: nativeChatBackgroundWaitActivity(count) }]
  }

  /** Turn end clears the activity line itself. */
  end(turn: string): void {
    if (this.waiting?.turn === turn) {
      this.waiting = undefined
    }
  }

  dispose(): void {
    this.waiting = undefined
  }
}
