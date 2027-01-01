import {
  sameAgentSessionContextUsage,
  type AgentSessionContextUsage
} from '#shared/agent-session/conversation-context/agent-session-context-usage'
import { isAgentSessionContextClear } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import { mergeLiveContextUsage } from '#shared/agent-session/conversation-context/structured-agent-session-context-usage'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { readAgentJournalTurn } from '#shared/agent-session/lifecycle/records/agent-session-turn-record'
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
  private readonly persistedBySession = new Map<string, AgentSessionContextUsage>()
  private readonly persistedRevisions = new Map<string, number>()
  private persistedMutationSeq = 0

  constructor(private readonly port: ContextUsageDeliveryPort) {}

  persistedRevision(sessionId: string): number {
    return this.persistedRevisions.get(sessionId) ?? 0
  }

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

  rememberPersisted(
    sessionId: string,
    contextUsage: AgentSessionContextUsage | null,
    expectedRevision?: number
  ): boolean {
    if (expectedRevision !== undefined && this.persistedRevision(sessionId) !== expectedRevision) {
      return false
    }
    if (!contextUsage || (!contextUsage.used && !contextUsage.window)) {
      this.persistedBySession.delete(sessionId)
      return true
    }
    rememberLatestPerSession(this.persistedBySession, sessionId, contextUsage)
    return true
  }

  observeJournalCommit(
    sessionId: string,
    items: readonly Pick<AgentJournalRenderItem, 'body'>[] | undefined
  ): void {
    if (!items?.length) {
      return
    }
    let current = this.persistedBySession.get(sessionId)
    let changed = false
    for (const item of items) {
      if (isAgentSessionContextClear(item.body)) {
        current = undefined
        changed = true
        continue
      }
      const facts = readAgentJournalTurn(item.body)?.contextUsage
      if (facts?.used || facts?.window) {
        current = {
          ...(current?.used ? { used: current.used } : {}),
          ...(current?.window ? { window: current.window } : {}),
          ...(facts.used ? { used: facts.used } : {}),
          ...(facts.window ? { window: facts.window } : {})
        }
        changed = true
      }
    }
    if (changed) {
      rememberLatestPerSession(this.persistedRevisions, sessionId, ++this.persistedMutationSeq)
      rememberLatestPerSession(this.persistedBySession, sessionId, current ?? null)
    }
  }

  latestMerged(
    sessionId: string,
    persistedOverride?: AgentSessionContextUsage | null
  ): AgentSessionContextUsage | null {
    const persisted =
      persistedOverride !== undefined
        ? persistedOverride
        : (this.persistedBySession.get(sessionId) ?? null)
    const live = this.bySession.get(sessionId) ?? null
    const merged = mergeLiveContextUsage(persisted ?? {}, live)
    return merged.used || merged.window ? merged : null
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

  /** Restates the retained value after opening frames; a resumed reader may hold a stale one. */
  opened(subscriber: Subscriber): void {
    this.port.send(subscriber, this.bySession.get(subscriber.sessionId) ?? null, this.port.now())
  }
}
