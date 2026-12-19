import type { ConnectorEvent } from '../../shared/connectors/connector-cloud-contract'
import { CONNECTOR_AUDIENCE_EVENTS_VERSION } from '../../shared/connectors/connector-cloud-contract'
import type { ConversationWatchListener } from '../external-conversations/external-conversation-events'
import type { ConnectorFailure } from './connector-cloud-request'
import type { ConnectorTurnEvents } from './connector-turn-events'

/** A hello's event watch and protocol fence; rejected audience batches are rebuilt, never downgraded. */
export class ConnectorEventRequests {
  private release: (() => void) | null = null
  private pause: Promise<null> | null = null
  private lastRefusal: string | null = null

  constructor(
    private readonly deps: {
      events: ConnectorTurnEvents
      watch: (listener: ConversationWatchListener) => () => void
      observe: ConversationWatchListener
      flush: () => void
      post: (
        body: unknown,
        helloRev: number,
        events: readonly ConnectorEvent[]
      ) => Promise<ConnectorFailure | null>
      rejected: (helloRev: number, failure: ConnectorFailure) => Promise<null> | null
    }
  ) {}

  waitForRetry(): Promise<null> | null {
    return this.pause
  }

  /** Each hello: its events flush replies the journal hands over, and the journal drains. */
  watch(): void {
    this.deps.events.useReplyFlush(this.deps.flush)
    void this.deps.events.drainReplies()
    const previous = this.release
    this.release = this.deps.watch((event) => {
      this.deps.events.observe(event)
      this.deps.observe(event)
      this.deps.flush()
    })
    previous?.()
  }

  stop(): void {
    this.deps.events.useReplyFlush(null)
    this.release?.()
    this.release = null
  }

  async post(
    events: ConnectorEvent[],
    helloRev: number,
    seq: number
  ): Promise<ConnectorFailure | null> {
    const v = this.deps.events.requestVersion(helloRev)
    const failure = await this.deps.post({ v, helloRev, seq, events }, helloRev, events)
    if (failure?.status === 400) {
      this.warnRefused(failure, events)
    } else if (!failure) {
      this.lastRefusal = null
    }
    // A batch with replies is never an audience rejection: the sender splits it down to the one
    // event the cloud can't take, so its siblings still go.
    const replies = events.some((event) => event.kind === 'reply')
    if (v === CONNECTOR_AUDIENCE_EVENTS_VERSION && failure?.status === 400 && !replies) {
      const pause = this.deps.rejected(helloRev, failure)
      if (pause) {
        this.pause = pause
        this.stop()
        this.deps.events.resetLive()
      }
    }
    return failure
  }

  /** Once per distinct refusal until a batch lands: a rejected one is rebuilt and sent again. */
  private warnRefused(failure: ConnectorFailure, events: readonly ConnectorEvent[]): void {
    const { error, reason, message } = failure
    const refusal = JSON.stringify([error, reason, message])
    if (refusal !== this.lastRefusal) {
      this.lastRefusal = refusal
      console.warn('[connector] Quibo Cloud refused an events batch as invalid', {
        error,
        reason,
        message,
        kinds: [...new Set(events.map((event) => event.kind))]
      })
    }
  }
}
