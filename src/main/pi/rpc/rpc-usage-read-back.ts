import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { PiRpcModel } from './options/rpc-model-schema'
import type { PiRpcContextUsage } from './rpc-context-usage'
import type { PiRpcTurnDeps } from './rpc-session-contracts'

/** Pi announces neither its usage nor a model switch, so both are read back from it. */
export class PiRpcUsageReadBack {
  constructor(
    private readonly context: PiRpcContextUsage,
    private readonly deps: Pick<PiRpcTurnDeps, 'lane' | 'request' | 'diagnostic' | 'endedReplay'>,
    private readonly ended: () => boolean
  ) {}

  /** A new or first-seen model's usage is read back rather than shown unknown or left stale. */
  modelInForce(model: PiRpcModel | undefined): void {
    const { readBack, events } = this.context.setModel(model, Date.now())
    if (readBack) {
      this.refresh(events)
    } else {
      this.deps.lane.apply(events)
    }
  }

  /** `held` stands in when Pi states no usage. */
  refresh(held: readonly ProviderTimelineEvent[] = []): void {
    const stats = this.deps.endedReplay
      ? Promise.resolve(undefined)
      : this.deps
          .request('get_session_stats')
          .catch((error: unknown) => this.deps.diagnostic?.(error))
    void stats
      .then((value) => {
        const usage = this.context.stats(value, Date.now())
        let shown: readonly ProviderTimelineEvent[] = usage
        const hasTokenUsage = usage.some(
          (e) => e.type === 'context.usage' && (e.usage.used || e.usage.window)
        )
        if (!hasTokenUsage && held.length > 0) {
          // Stats omitted token facts (or failed): preserve held token facts (e.g. window / unknown) with any metrics.
          if (usage.length > 0) {
            shown = [
              ...held,
              ...usage.map((e) =>
                e.type === 'context.usage'
                  ? {
                      ...e,
                      usage: {
                        ...(held[0]?.type === 'context.usage' ? held[0].usage : {}),
                        ...e.usage
                      }
                    }
                  : e
              )
            ]
          } else {
            shown = held
          }
        }
        if (!this.ended() && shown.length > 0) {
          this.deps.lane.apply(shown)
        }
      })
      .catch((error: unknown) => this.deps.diagnostic?.(error))
  }
}
