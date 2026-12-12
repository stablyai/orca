import { sameAgentSessionContextUsageFacts } from '../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpContextUsageResolver } from '../launch/acp-launch-contract'

/** Keep late measurements in the same lane and turn as the original provider reading. */
export class AcpLaneContextUsage {
  private pending?: AbortController

  constructor(
    private readonly resolve: AcpContextUsageResolver,
    private readonly publish: (
      event: Extract<ProviderTimelineEvent, { type: 'context.usage' }>
    ) => void
  ) {}

  cancel(): void {
    this.pending?.abort()
    this.pending = undefined
  }

  project(events: readonly ProviderTimelineEvent[]): readonly ProviderTimelineEvent[] {
    let projected: ProviderTimelineEvent[] | undefined
    for (const [index, event] of events.entries()) {
      if (event.type === 'turn.open' || event.type === 'session.ended') {
        this.cancel()
      }
      if (event.type !== 'context.usage') {
        continue
      }
      this.cancel()
      const { live, refine } = this.resolve(event.usage)
      if (live !== event.usage) {
        projected ??= events.slice()
        projected[index] = { ...event, usage: live }
      }
      if (refine) {
        const pending = new AbortController()
        this.pending = pending
        void refine(pending.signal).then(
          (usage) => {
            if (
              !pending.signal.aborted &&
              usage &&
              !sameAgentSessionContextUsageFacts(live, usage)
            ) {
              this.publish({ ...event, usage })
            }
          },
          () => {
            // Cancelled or unavailable. The live estimate already stands.
          }
        )
      }
    }
    return projected ?? events
  }
}
