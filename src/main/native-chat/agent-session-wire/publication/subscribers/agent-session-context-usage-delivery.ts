import {
  sameAgentSessionContextUsage,
  type AgentSessionContextUsage
} from '../../../../../shared/agent-session/conversation-context/agent-session-context-usage'
import type { AgentSessionSubscribeEvent } from '../../../../../shared/agent-session/agent-session-wire'
import type { Subscriber } from './agent-session-subscribe-input'
import { emptyAgentSessionBatch } from './agent-session-empty-batch'
import { rememberLatestPerSession } from './structured-agent-session-activity-retention'

type ContextUsageDeliveryPort = {
  subscribers: (sessionId: string) => readonly Subscriber[]
  send: (subscriber: Subscriber, event: () => AgentSessionSubscribeEvent) => void
  now: () => number
}

/** Each session's latest unpersisted mid-turn context reading, delivered in memory to live subscribers. */
export class AgentSessionContextUsageDelivery {
  private readonly bySession = new Map<string, AgentSessionContextUsage>()

  constructor(private readonly port: ContextUsageDeliveryPort) {}

  publish(sessionId: string, contextUsage: AgentSessionContextUsage | null): void {
    if (contextUsage === null) {
      if (!this.bySession.has(sessionId)) {
        return
      }
      this.bySession.delete(sessionId)
    } else {
      if (sameAgentSessionContextUsage(this.bySession.get(sessionId), contextUsage)) {
        return
      }
      rememberLatestPerSession(this.bySession, sessionId, contextUsage)
    }
    for (const subscriber of this.port.subscribers(sessionId)) {
      this.send(subscriber, contextUsage)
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

  /** Deliver any active mid-turn live reading after opening frames. */
  opened(subscriber: Subscriber): void {
    const current = this.bySession.get(subscriber.sessionId)
    if (current !== undefined) {
      this.send(subscriber, current)
    }
  }

  private send(subscriber: Subscriber, contextUsage: AgentSessionContextUsage | null): void {
    const hostNow = this.port.now()
    this.port.send(subscriber, () => ({
      type: 'batch',
      sessionId: subscriber.sessionId,
      batch: emptyAgentSessionBatch(subscriber.cursor),
      fence: subscriber.fence,
      hostNow,
      contextUsage
    }))
  }
}
