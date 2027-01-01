import {
  sameAgentSessionContextUsage,
  type AgentSessionContextUsage
} from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { Subscriber } from './agent-session-subscribe-input'
import { rememberLatestPerSession } from './structured-agent-session-activity-retention'

type ContextUsageDeliveryPort = {
  subscribers: (sessionId: string) => readonly Subscriber[]
  send: (
    subscriber: Subscriber,
    contextUsage: AgentSessionContextUsage | null,
    hostNow: number
  ) => void
  now: () => number
}

/** Each session's latest unpersisted mid-turn context reading, delivered in memory to live subscribers. */
export class AgentSessionContextUsageDelivery {
  private readonly bySession = new Map<string, AgentSessionContextUsage>()

  constructor(private readonly port: ContextUsageDeliveryPort) {}

  publish(sessionId: string, contextUsage: AgentSessionContextUsage | null): void {
    // A clear always goes out: a reader may hold one this map already evicted.
    if (contextUsage === null) {
      this.bySession.delete(sessionId)
    } else {
      if (sameAgentSessionContextUsage(this.bySession.get(sessionId), contextUsage)) {
        return
      }
      rememberLatestPerSession(this.bySession, sessionId, contextUsage)
    }
    const hostNow = this.port.now()
    for (const subscriber of this.port.subscribers(sessionId)) {
      this.port.send(subscriber, contextUsage, hostNow)
    }
  }

  clearMany(sessions: Iterable<string | { sessionId: string }>): void {
    for (const entry of sessions) {
      this.publish(typeof entry === 'string' ? entry : entry.sessionId, null)
    }
  }

  clearIf(sessionId: string, condition: boolean | undefined): void {
    if (condition) {
      this.publish(sessionId, null)
    }
  }

  /** Latest in-memory context reading for `sessionId`, or null when none has been published. */
  latest(sessionId: string): AgentSessionContextUsage | null {
    return this.bySession.get(sessionId) ?? null
  }

  /** Restates the retained value after opening frames; a resumed reader may hold a stale one. */
  opened(subscriber: Subscriber): void {
    this.port.send(subscriber, this.bySession.get(subscriber.sessionId) ?? null, this.port.now())
  }
}
